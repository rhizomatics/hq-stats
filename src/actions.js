// GitHub Actions state per public repo (RFC 0001, docs/developer/rfcs): the `actions` domain of `collect --current`,
// written to <data_dir>/current/actions.json and read by `build` into stats.json's `actions`.
//
// Per workflow:  red       = its latest counted run failed
//                flapping  = passing now, but 3+ separate failure streaks in the last 7 days and a run failed in the
//                            24 hours before the collect
//                recovered = passing now, and either a run failed in the last 24 hours, or it was flapping but has
//                            had no failures for 24 hours or more
//                green     = passing, no failures in the last day and not flapping this week
// Runs from pull requests and Dependabot branches don't count: they test proposed changes, not the repo's own
// state; nor do cancelled, skipped or neutral ones, which say nothing about health. Copilot's pull request reviews
// (dynamic/agents/*) aren't the repo's own jobs and are left out.
//
// Each workflow has a kind, from `[stats.actions]` (optional): `quality`, `admin` or `beta`, matched against the
// last part of its path; any other workflow is a `build`. A repo's `state` is its worst build's, and each other kind
// has a state of its own, so a failed label sync never shows as a broken build. Dependabot's update jobs are judged
// per ecosystem, and a failing one makes the repo's `quality` red.
//
// Incremental: each repo's entry keeps its counted runs of the last 7 days (and each workflow's latest, however old)
// and its workflow list's ETag, so the next collect asks only for runs created since the last one, and for the
// workflow list only if it changed. A workflow with no run on record is fetched on its own once. With no entry, or
// one older than 7 days, everything is fetched again.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { get, HttpError, NOT_MODIFIED } from "./http.js";

export const CURRENT_DIR = "current";
export const ACTIONS_FILE = "actions.json";
const DAY = 86_400_000;
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const PR_EVENTS = new Set(["pull_request", "pull_request_target", "merge_group"]);
const UNCOUNTED = new Set(["cancelled", "skipped", "neutral"]);
const RANK = { red: 4, flapping: 3, recovered: 2, green: 1, none: 0 };
const FLAPPING_STREAKS = 3; // separate failure streaks in 7 days
const WINDOW = 7 * DAY; // the flapping window, and how long runs are kept
// Runs are asked for from this long before the last collect: one created before it that was still going then is
// picked up when it finishes. 6 hours is GitHub's limit for a job on its own runners.
const OVERLAP = 6 * 3600_000;
const FULL_PAGES = 5; // a full fetch goes back 7 days or this many pages of 100, whichever comes first
const SINCE_PAGES = 10;
const DEPENDABOT = "dynamic/dependabot/dependabot-updates";
const KINDS = ["quality", "admin", "beta"];

// `[stats.actions]`: lists of workflow file names per kind. All optional; none means every workflow is a build.
export function actionKinds(settings) {
  if (settings == null) return {};
  if (typeof settings !== "object" || Array.isArray(settings)) throw new Error("[stats.actions] should be a table");
  const kinds = {};
  for (const k of KINDS) {
    const v = settings[k];
    if (v == null) continue;
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
      throw new Error(`[stats.actions] ${k} should be a list of workflow file names`);
    kinds[k] = v;
  }
  return kinds;
}

const kindOf = (wf, kinds) => KINDS.find((k) => kinds[k]?.includes(wf.path.split("/").at(-1))) ?? "build";
const worst = (states) => states.reduce((s, x) => (RANK[x] > RANK[s] ? x : s), "none");
const counted = (run) =>
  !PR_EVENTS.has(run.event) && !run.head_branch?.startsWith("dependabot/") && !UNCOUNTED.has(run.conclusion);
// What's kept of a run: enough to judge its workflow again next time. Its page is
// https://github.com/<owner>/<repo>/actions/runs/<id>, so the URL isn't kept; `name` only for Dependabot's jobs.
const compact = (run, dependabot) => ({
  id: run.id,
  workflow_id: run.workflow_id,
  ...(dependabot && { name: run.name }),
  conclusion: run.conclusion,
  created_at: run.created_at,
  updated_at: run.updated_at,
});
const newestFirst = (a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id;

// Separate runs of consecutive failures among runs since `from` (newest first).
function failureStreaks(runs, from) {
  let streaks = 0;
  let inStreak = false;
  for (const r of runs.filter((x) => Date.parse(x.created_at) >= from)) {
    const failed = FAILED.has(r.conclusion);
    if (failed && !inStreak) streaks += 1;
    inStreak = failed;
  }
  return streaks;
}

// One workflow's state from its counted runs, newest first; null with none.
export function workflowHealth(wf, own, now, kinds = {}) {
  const latest = own[0];
  if (!latest) return null;
  const recentFailures = own.filter((r) => FAILED.has(r.conclusion) && Date.parse(r.updated_at) >= now - DAY);
  const streaks7d = failureStreaks(own, now - WINDOW);
  const state = FAILED.has(latest.conclusion)
    ? "red"
    : streaks7d >= FLAPPING_STREAKS && recentFailures.length
      ? "flapping"
      : recentFailures.length || streaks7d >= FLAPPING_STREAKS
        ? "recovered"
        : "green";
  // The link: the latest run when red, else the last failure of the week (what made it flapping or recovered), else
  // the latest.
  const lastFailure = own.find((r) => FAILED.has(r.conclusion) && Date.parse(r.created_at) >= now - WINDOW);
  return {
    name: wf.name,
    kind: kindOf(wf, kinds),
    state,
    conclusion: latest.conclusion,
    lastRun: latest.updated_at,
    url: (state === "red" || !lastFailure ? latest : lastFailure).url,
    failures24h: recentFailures.length,
    streaks7d,
  };
}

// Dependabot runs one job per ecosystem and directory ("uv in /."), each judged on its own latest run. Jobs that
// missed the latest round (3 days) have been dropped from its config.
export function dependabotFailures(own) {
  if (!own.length) return [];
  const newest = Date.parse(own[0].created_at);
  const latestByJob = new Map();
  for (const r of own) {
    const job = r.name.split(" - Update")[0].split(" for ")[0];
    if (!latestByJob.has(job) && Date.parse(r.created_at) >= newest - 3 * DAY) latestByJob.set(job, r);
  }
  return [...latestByJob]
    .filter(([, r]) => FAILED.has(r.conclusion))
    .map(([job, r]) => ({ job, since: r.updated_at, url: r.url }));
}

// A workflow's runs worth keeping: the last 7 days, and whatever is within 3 days of its newest (Dependabot's
// round), so a rarely-run workflow keeps its latest.
function keep(runs, now) {
  const byWorkflow = Map.groupBy(runs, (r) => r.workflow_id);
  return [...byWorkflow.values()].flatMap((own) => {
    own.sort(newestFirst);
    const from = Math.min(now - WINDOW, Date.parse(own[0].created_at) - 3 * DAY);
    return own.filter((r) => Date.parse(r.created_at) >= from);
  });
}

// The failed runs a re-run would change the state of: each workflow's latest, and each Dependabot job's in its round.
function decisiveFailures(runs, dependabotIds) {
  const byWorkflow = Map.groupBy(runs, (r) => r.workflow_id);
  return [...byWorkflow.entries()].flatMap(([id, own]) => {
    own.sort(newestFirst);
    if (!dependabotIds.has(id)) return FAILED.has(own[0].conclusion) ? [own[0]] : [];
    const newest = Date.parse(own[0].created_at);
    return own.filter((r) => FAILED.has(r.conclusion) && Date.parse(r.created_at) >= newest - 3 * DAY);
  });
}

// One repo's state, from its previous entry where it has one. `prev` is that entry, or null for a full fetch.
export async function repoActions(fullName, token, prev, now, kinds = {}) {
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  const base = `https://api.github.com/repos/${fullName}`;

  const listed = await get(`${base}/actions/workflows?per_page=100`, { headers, etag: prev?.cache.etag ?? null });
  const workflows =
    listed === NOT_MODIFIED
      ? prev.cache.workflows
      : listed.body.workflows.map((w) => ({ id: w.id, name: w.name, path: w.path, state: w.state }));
  const etag = listed === NOT_MODIFIED ? prev.cache.etag : listed.etag;

  const since = prev ? new Date(Date.parse(prev.collected_at) - OVERLAP).toISOString().replace(/\.\d+Z$/, "Z") : null;
  const fetched = [];
  for (let page = 1; page <= (since ? SINCE_PAGES : FULL_PAGES); page += 1) {
    const { workflow_runs: runs } = await get(
      `${base}/actions/runs?status=completed&exclude_pull_requests=true&per_page=100&page=${page}` +
        (since ? `&created=${encodeURIComponent(`>=${since}`)}` : ""),
      { headers },
    );
    fetched.push(...runs);
    if (runs.length < 100 || (!since && Date.parse(runs.at(-1).created_at) < now - WINDOW)) break;
  }
  const dependabotIds = new Set(workflows.filter((w) => w.path === DEPENDABOT).map((w) => w.id));
  const byId = new Map((prev?.cache.runs ?? []).map((r) => [r.id, r]));
  const add = (r) => byId.set(r.id, compact(r, dependabotIds.has(r.workflow_id)));
  for (const r of fetched.filter(counted)) add(r);

  // A re-run keeps its run's id and creation date, so the list above misses one of an older run. Where that could
  // change a state (a failure that decides it), the run is read again.
  if (since) {
    const seen = new Set(fetched.map((r) => r.id));
    for (const old of decisiveFailures([...byId.values()], dependabotIds)) {
      if (seen.has(old.id)) continue;
      let run;
      try {
        run = await get(`${base}/actions/runs/${old.id}`, { headers });
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) {
          byId.delete(old.id); // deleted since
          continue;
        }
        throw e;
      }
      if (run.status !== "completed") continue; // re-running now: judged when it finishes
      if (counted(run)) add(run);
      else byId.delete(old.id);
    }
  }

  const active = workflows.filter((w) => w.state === "active" && !w.path.startsWith("dynamic/agents/"));
  const checked = new Set(prev?.cache.checked ?? []);
  const hasRuns = new Set([...byId.values()].map((r) => r.workflow_id));
  for (const wf of active) {
    if (hasRuns.has(wf.id) || checked.has(wf.id)) continue;
    // One that runs rarely: its own latest 30.
    const { workflow_runs: runs } = await get(
      `${base}/actions/workflows/${wf.id}/runs?status=completed&exclude_pull_requests=true&per_page=30`,
      { headers },
    );
    for (const r of runs.filter(counted)) add(r);
  }

  const runs = keep([...byId.values()], now);
  const ownRuns = (wf) =>
    runs
      .filter((r) => r.workflow_id === wf.id)
      .sort(newestFirst)
      .map((r) => ({ ...r, url: `https://github.com/${fullName}/actions/runs/${r.id}` }));
  const list = active
    .filter((w) => w.path !== DEPENDABOT)
    .map((w) => workflowHealth(w, ownRuns(w), now, kinds))
    .filter(Boolean)
    .sort((a, b) => RANK[b.state] - RANK[a.state] || a.name.localeCompare(b.name));
  const dependabot = active.filter((w) => w.path === DEPENDABOT).flatMap((w) => dependabotFailures(ownRuns(w)));
  const stateOf = (kind) => worst(list.filter((w) => w.kind === kind).map((w) => w.state));
  return {
    collected_at: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"),
    state: stateOf("build"),
    quality: dependabot.length ? "red" : stateOf("quality"),
    admin: stateOf("admin"),
    beta: stateOf("beta"),
    workflows: list,
    dependabot,
    cache: { etag, workflows, checked: active.map((w) => w.id), runs },
  };
}

async function readPrevious(file) {
  try {
    const prev = JSON.parse(await readFile(file, "utf8"));
    return prev && typeof prev.repos === "object" ? prev : null;
  } catch {
    return null;
  }
}

// Every repo in `repos` (owner/name, all public), a few at a time to stay inside GitHub's secondary rate limits.
// A repo that fails keeps its previous entry, with a note; if every repo fails, nothing is written and this throws.
export async function collectActions({ dir, repos, token, kinds = {}, now = Date.now(), log = console.log }) {
  const file = path.join(dir, CURRENT_DIR, ACTIONS_FILE);
  const prev = await readPrevious(file);
  const out = { collected_at: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"), notes: [], repos: {} };
  const errors = [];
  for (let i = 0; i < repos.length; i += 4) {
    await Promise.all(
      repos.slice(i, i + 4).map(async (fullName) => {
        const name = fullName.split("/")[1];
        const before = prev?.repos[name];
        const fresh = before && now - Date.parse(before.collected_at) < WINDOW ? before : null;
        try {
          out.repos[name] = await repoActions(fullName, token, fresh, now, kinds);
        } catch (e) {
          errors.push(name);
          if (before) {
            out.repos[name] = before;
            out.notes.push(`${name}: workflow runs unavailable (${e.message}); state as of ${before.collected_at}.`);
          } else out.notes.push(`${name}: workflow runs unavailable (${e.message}).`);
        }
      }),
    );
  }
  if (repos.length && errors.length === repos.length)
    throw new Error(`actions: no repo's workflow runs could be read; ${file} left as it was`);
  out.repos = Object.fromEntries(Object.entries(out.repos).sort(([a], [b]) => a.localeCompare(b)));
  await mkdir(path.dirname(file), { recursive: true });
  // Written whole, then moved into place: a reader never sees half a file.
  await writeFile(`${file}.tmp`, `${JSON.stringify(out, null, 1)}\n`);
  await rename(`${file}.tmp`, file);
  const states = Object.values(out.repos);
  const count = (s, key = "state") => states.filter((r) => r[key] === s).length;
  log(
    `actions: ${states.length} repos, builds ${count("red")} red, ${count("flapping")} flapping, ${count("recovered")} recovered; ` +
      `quality ${count("red", "quality")} red${errors.length ? `; unavailable: ${errors.join(", ")}` : ""}`,
  );
  return { file, errors };
}

// stats.json's `actions`: the file without what's kept only for the next collect; null without one.
export async function actionsForBuild(dir) {
  const prev = await readPrevious(path.join(dir, CURRENT_DIR, ACTIONS_FILE));
  if (!prev) return null;
  return {
    collectedAt: prev.collected_at,
    notes: prev.notes ?? [],
    repos: Object.fromEntries(
      Object.entries(prev.repos).map(([name, { cache: _cache, collected_at, ...rest }]) => [
        name,
        { collectedAt: collected_at, ...rest },
      ]),
    ),
  };
}
