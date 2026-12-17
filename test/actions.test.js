// GitHub Actions state per repo (src/actions.js, RFC 0001): judging workflows, incremental collection, the file.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import {
  actionKinds,
  actionsForBuild,
  collectActions,
  dependabotFailures,
  repoActions,
  workflowHealth,
} from "../src/actions.js";
import { aggregate } from "../src/aggregate.js";
import { loadConfig } from "../src/config.js";

const API = "https://api.github.com/repos/me/data";
const NOW = Date.parse("2026-01-10T12:00:00Z");
const H = 3600_000;
const at = (hoursAgo) => new Date(NOW - hoursAgo * H).toISOString().replace(/\.\d+Z$/, "Z");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const wf = (id, file, extra = {}) => ({ id, name: file, path: `.github/workflows/${file}`, state: "active", ...extra });
let nextId = 1000;
const run = (workflow_id, conclusion, hoursAgo, extra = {}) => ({
  id: (nextId += 1),
  workflow_id,
  name: "run",
  event: "push",
  head_branch: "main",
  status: "completed",
  conclusion,
  created_at: at(hoursAgo),
  updated_at: at(hoursAgo),
  html_url: "x",
  ...extra,
});
// A workflow's own runs as the module keeps them (newest first, with a url).
const own = (...runs) => runs.map((r) => ({ ...r, url: `u/${r.id}` }));

test("workflowHealth: red, flapping, recovered and green, and what each links to", () => {
  const w = wf(1, "ci.yml");
  const red = own(run(1, "failure", 1), run(1, "success", 2));
  assert.deepEqual([workflowHealth(w, red, NOW).state, workflowHealth(w, red, NOW).url], ["red", red[0].url]);
  // 3 separate failure streaks in the week, one in the last day: flapping, linking the last failure.
  const flapping = own(
    run(1, "success", 1),
    run(1, "failure", 2),
    run(1, "success", 30),
    run(1, "failure", 40),
    run(1, "success", 50),
    run(1, "timed_out", 60),
  );
  const f = workflowHealth(w, flapping, NOW);
  assert.deepEqual([f.state, f.streaks7d, f.failures24h, f.url], ["flapping", 3, 1, flapping[1].url]);
  // 3 streaks, but none in the last day: recovered.
  const quiet = own(
    run(1, "success", 25),
    run(1, "failure", 30),
    run(1, "success", 35),
    run(1, "failure", 40),
    run(1, "success", 50),
    run(1, "failure", 60),
  );
  assert.equal(workflowHealth(w, quiet, NOW).state, "recovered");
  // A failure from before the week is neither counted nor linked.
  const green = own(run(1, "success", 1), run(1, "startup_failure", 24 * 8));
  const g = workflowHealth(w, green, NOW);
  assert.deepEqual([g.state, g.url, g.kind], ["green", green[0].url, "build"]);
  assert.equal(workflowHealth(w, [], NOW), null);
});

test("workflow kinds come from [stats.actions]; without it every workflow is a build", () => {
  const kinds = actionKinds({ quality: ["codeql.yml"], beta: ["ha-beta.yml"] });
  const r = own(run(1, "success", 1));
  assert.equal(workflowHealth(wf(1, "codeql.yml"), r, NOW, kinds).kind, "quality");
  assert.equal(workflowHealth(wf(1, "ci.yml"), r, NOW, kinds).kind, "build");
  assert.deepEqual(actionKinds(undefined), {});
  assert.throws(() => actionKinds({ admin: "labels.yml" }), /admin should be a list/);
  assert.throws(() => actionKinds(["x"]), /should be a table/);
});

test("dependabotFailures: each job's latest run of the round", () => {
  const runs = own(
    run(9, "failure", 1, { name: "npm_and_yarn in /. - Update #1" }),
    run(9, "success", 2, { name: "pip in /. - Update #2" }),
    run(9, "success", 3, { name: "npm_and_yarn in /. - Update #3" }),
    run(9, "failure", 24 * 5, { name: "docker in /. - Update #4" }), // not in the latest round: dropped from the config
  );
  assert.deepEqual(
    dependabotFailures(runs).map((d) => d.job),
    ["npm_and_yarn in /."],
  );
});

// Answers GitHub from `routes` (URL -> body, or a function of the request); records every request.
function mockGithub(routes) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, etag: init?.headers?.["If-None-Match"] });
    const route = routes[u.split("&created=")[0]] ?? routes[u];
    if (route === undefined) return new Response('{"message":"Not Found"}', { status: 404 });
    const body = typeof route === "function" ? route(u, init) : route;
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { headers: { etag: 'W/"e1"' } });
  };
  return calls;
}

const RUNS = `${API}/actions/runs?status=completed&exclude_pull_requests=true&per_page=100&page=1`;
const WORKFLOWS = `${API}/actions/workflows?per_page=100`;
const ownRuns = (id) => `${API}/actions/workflows/${id}/runs?status=completed&exclude_pull_requests=true&per_page=30`;

test("repoActions: a full fetch, leaving out pull requests, Dependabot branches, Copilot reviews and disabled workflows", async () => {
  const workflows = [
    wf(1, "ci.yml"),
    wf(2, "codeql.yml"), // runs rarely: fetched on its own
    wf(3, "old.yml", { state: "disabled_manually" }),
    { id: 4, name: "Copilot", path: "dynamic/agents/copilot", state: "active" },
    { id: 9, name: "Dependabot Updates", path: "dynamic/dependabot/dependabot-updates", state: "active" },
  ];
  const calls = mockGithub({
    [WORKFLOWS]: { workflows },
    [RUNS]: {
      workflow_runs: [
        run(1, "failure", 1, { event: "pull_request" }),
        run(1, "failure", 1, { head_branch: "dependabot/npm/x" }),
        run(1, "cancelled", 2),
        run(1, "success", 3),
        run(9, "failure", 4, { name: "npm_and_yarn in /. - Update #7" }),
      ],
    },
    [ownRuns(2)]: { workflow_runs: [run(2, "failure", 24 * 20)] },
  });
  const r = await repoActions("me/data", "t", null, NOW, { quality: ["codeql.yml"] });
  assert.deepEqual(
    r.workflows.map((w) => [w.name, w.kind, w.state]),
    [
      ["codeql.yml", "quality", "red"],
      ["ci.yml", "build", "green"],
    ],
  );
  assert.deepEqual([r.state, r.quality, r.admin, r.beta], ["green", "red", "none", "none"]);
  assert.deepEqual(
    r.dependabot.map((d) => [d.job, d.url.startsWith("https://github.com/me/data/actions/runs/")]),
    [["npm_and_yarn in /.", true]],
  );
  // The disabled workflow and Copilot's were never fetched on their own; the kept runs don't carry URLs.
  assert.equal(calls.filter((c) => c.url.includes("/workflows/3/") || c.url.includes("/workflows/4/")).length, 0);
  assert.ok(r.cache.runs.every((x) => !("url" in x)));
  assert.deepEqual(r.cache.checked, [1, 2, 9]);
});

test("repoActions: incremental, from the last entry; a re-run of an old failure is read again", async () => {
  const workflows = [wf(1, "ci.yml"), wf(2, "codeql.yml")];
  mockGithub({
    [WORKFLOWS]: { workflows },
    [RUNS]: { workflow_runs: [] },
    [ownRuns(2)]: { workflow_runs: [run(2, "success", 24 * 20)] },
  });
  const failed = run(1, "failure", 10);
  globalThis.fetch = (
    (inner) => async (url, init) =>
      String(url) === RUNS ? new Response(JSON.stringify({ workflow_runs: [failed] })) : inner(url, init)
  )(globalThis.fetch);
  const first = await repoActions("me/data", "t", null, NOW - 4 * H, {});
  assert.equal(first.state, "red");

  // 4 hours later: the workflow list hasn't changed (304), nothing new has run, and the failed run was re-run and
  // passed. One call for the runs since, one for the re-run; codeql (rarely run) isn't fetched again.
  const calls = mockGithub({
    [WORKFLOWS]: () => new Response(null, { status: 304 }),
    [RUNS]: { workflow_runs: [] },
    [`${API}/actions/runs/${failed.id}`]: { ...failed, conclusion: "success", updated_at: at(1) },
  });
  const next = await repoActions("me/data", "t", first, NOW, {});
  assert.equal(next.state, "green");
  assert.deepEqual(next.cache.workflows, first.cache.workflows);
  const runsCall = calls.find((c) => c.url.startsWith(RUNS));
  // From 6 hours before the last collect, so a run still going then is picked up.
  assert.ok(runsCall.url.endsWith(`&created=${encodeURIComponent(`>=${at(10)}`)}`), runsCall.url);
  assert.equal(calls.find((c) => c.url === WORKFLOWS).etag, 'W/"e1"');
  assert.equal(calls.length, 3);
  assert.ok(!calls.some((c) => c.url.includes("/workflows/2/")));
});

async function dataDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "hq-stats-"));
  return dir;
}

test("collectActions: a repo that fails keeps its last state with a note; if every repo fails, nothing is written", async () => {
  const dir = await dataDir();
  mockGithub({ [WORKFLOWS]: { workflows: [wf(1, "ci.yml")] }, [RUNS]: { workflow_runs: [run(1, "success", 1)] } });
  const quiet = () => {};
  const repos = ["me/data", "me/gone"];
  const first = await collectActions({ dir, repos, token: "t", now: NOW - H, log: quiet });
  assert.deepEqual(first.errors, ["gone"]);
  const file = path.join(dir, "current", "actions.json");
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(Object.keys(saved.repos), ["data"]);
  assert.match(saved.notes[0], /^gone: workflow runs unavailable \(HTTP 404\)\.$/);

  // Now data fails while another repo is read: data keeps its last state, said so in a note.
  const OTHER = "https://api.github.com/repos/me/other";
  mockGithub({
    [WORKFLOWS]: () => new Response("{}", { status: 403 }),
    [`${OTHER}/actions/workflows?per_page=100`]: { workflows: [wf(1, "ci.yml")] },
    [`${OTHER}/actions/runs?status=completed&exclude_pull_requests=true&per_page=100&page=1`]: { workflow_runs: [] },
    [`${OTHER}/actions/workflows/1/runs?status=completed&exclude_pull_requests=true&per_page=30`]: {
      workflow_runs: [],
    },
  });
  const second = await collectActions({ dir, repos: ["me/data", "me/other"], token: "t", now: NOW, log: quiet });
  assert.deepEqual(second.errors, ["data"]);
  const kept = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(kept.repos.data, saved.repos.data);
  assert.match(kept.notes.join(" "), /data: workflow runs unavailable \(HTTP 403\); state as of /);

  // Nothing readable at all: the file stays as it was.
  const before = await readFile(file, "utf8");
  await assert.rejects(
    collectActions({ dir, repos: ["me/data"], token: "t", now: NOW, log: quiet }),
    /no repo's workflow runs could be read/,
  );
  assert.equal(await readFile(file, "utf8"), before);
});

test("build: stats.json's actions, without what's kept for the next collect; null without the file", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "hq-stats-"));
  await writeFile(path.join(dir, "hq.toml"), '[org]\ngithub = "me"\n\n[stats]\ncurrent = ["actions"]\n');
  await writeFile(path.join(dir, "products.toml"), "[data]\n");
  await mkdir(path.join(dir, "data", "stats"), { recursive: true });
  const snapshot = { repos: { data: { github: { stars: 1, views: [], clones: [], release_assets: {} } } } };
  await writeFile(path.join(dir, "data", "stats", "2026-01-10.json"), JSON.stringify(snapshot));
  const quiet = () => {};
  const cfg = loadConfig({ config: dir });
  assert.deepEqual(cfg.currentDomains, ["actions"]);
  assert.equal((await aggregate(cfg, { live: false, log: quiet, warn: quiet })).actions, null);

  mockGithub({ [WORKFLOWS]: { workflows: [wf(1, "ci.yml")] }, [RUNS]: { workflow_runs: [run(1, "failure", 1)] } });
  await collectActions({ dir: cfg.dataDir, repos: ["me/data"], token: "t", now: NOW, log: quiet });
  const { actions } = await aggregate(cfg, { live: false, log: quiet, warn: quiet });
  assert.equal(actions.collectedAt, "2026-01-10T12:00:00Z");
  assert.deepEqual(Object.keys(actions.repos.data).sort(), [
    "admin",
    "beta",
    "collectedAt",
    "dependabot",
    "quality",
    "state",
    "workflows",
  ]);
  assert.equal(actions.repos.data.state, "red");
  assert.deepEqual(await actionsForBuild(dir), null);
});

test("config: [stats] current names known domains only", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "hq-stats-"));
  await writeFile(path.join(dir, "hq.toml"), '[org]\ngithub = "me"\n\n[stats]\ncurrent = ["weather"]\n');
  await writeFile(path.join(dir, "products.toml"), "[data]\n");
  assert.throws(() => loadConfig({ config: dir }), /unknown domain "weather"/);
});
