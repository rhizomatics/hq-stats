// Private data (src/private.js, RFC 0002): security alerts, private repos, watched advisories and OSV text.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { loadConfig } from "../src/config.js";
import { alertAdvisoryIds, collectPrivate, osvRecord } from "../src/private.js";

const GH = "https://api.github.com";
const KEV = "https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json";
const OSV = "https://api.osv.dev/v1/vulns/";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Answers calls from `routes` (URL -> body, or a number for that status); anything else is a 404.
function mock(routes) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, auth: init?.headers?.Authorization });
    const r = routes[url];
    if (r === undefined) return new Response('{"message":"Not Found"}', { status: 404 });
    if (typeof r === "number") return new Response("{}", { status: r });
    if (r?.next)
      return new Response(JSON.stringify(r.body), { headers: { link: `<${r.next}>; rel="next", <x>; rel="last"` } });
    return new Response(JSON.stringify(r));
  };
  return calls;
}

const page = (url) => `${url}${url.includes("?") ? "&" : "?"}per_page=100`;
const repo = (name, extra = {}) => ({
  name,
  archived: false,
  fork: false,
  visibility: "public",
  created_at: "2025-01-01T00:00:00Z",
  pushed_at: "2026-01-01T00:00:00Z",
  description: null,
  ...extra,
});

async function config(extra = "") {
  const dir = await mkdtemp(path.join(tmpdir(), "hq-stats-"));
  await writeFile(
    path.join(dir, "hq.toml"),
    `[org]\ngithub = "me"\n\n[stats]\nprivate_dir = "private"\n${extra}\n[[security_watch]]\necosystem = "npm"\npackage = "@x/server"\narea = "x"\n`,
  );
  await writeFile(path.join(dir, "products.toml"), "[data]\n");
  return loadConfig({ config: dir });
}

const dependabotAlert = {
  number: 3,
  security_advisory: {
    severity: "high",
    summary: "bad",
    ghsa_id: "GHSA-2c3f-4g5h-6j7m",
    cve_id: "CVE-2026-1111",
    epss: { percentage: 0.5 },
  },
  security_vulnerability: { package: { name: "lib", ecosystem: "pip" }, first_patched_version: { identifier: "2.0" } },
  dependency: { manifest_path: "uv.lock", relationship: "transitive", scope: "runtime" },
  created_at: "2026-01-01T00:00:00Z",
  html_url: "https://github.com/me/data/security/dependabot/3",
};

const routes = (today) => ({
  [KEV]: {
    dateReleased: "2026-01-09",
    count: 2,
    vulnerabilities: [{ cveID: "CVE-2026-1111", dateAdded: "2026-01-05" }],
  },
  [page(`${GH}/orgs/me/repos?type=all`)]: [
    repo("data"),
    repo("secret", { visibility: "private", description: "ours" }),
    repo("old", { archived: true }),
  ],
  [`${GH}/advisories?type=reviewed&ecosystem=npm&affects=%40x%2Fserver&sort=published&per_page=100`]: [
    {
      ghsa_id: "GHSA-2222-3333-4444",
      cve_id: "CVE-2026-1111",
      severity: "critical",
      cvss: { score: 9.8 },
      epss: null,
      summary: "server hole",
      published_at: `${today}T00:00:00Z`,
      vulnerabilities: [
        { package: { name: "@x/server" }, vulnerable_version_range: "< 2", first_patched_version: "2.0.0" },
      ],
      html_url: "https://github.com/advisories/GHSA-2222-3333-4444",
    },
    { ghsa_id: "old", published_at: "2020-01-01T00:00:00Z", vulnerabilities: [{ package: { name: "@x/server" } }] },
    {
      ghsa_id: "other",
      published_at: `${today}T00:00:00Z`,
      vulnerabilities: [{ package: { name: "@x/server-plugin" } }],
    },
    {
      ghsa_id: "gone",
      published_at: `${today}T00:00:00Z`,
      withdrawn_at: today,
      vulnerabilities: [{ package: { name: "@x/server" } }],
    },
  ],
  [page(`${GH}/repos/me/data/dependabot/alerts?state=open`)]: [dependabotAlert],
  [page(`${GH}/repos/me/data/code-scanning/alerts?state=open`)]: [
    {
      number: 7,
      rule: { id: "py/x", security_severity_level: null, severity: "warning", description: "see CVE-2025-2222" },
      most_recent_instance: { location: { path: "a.py" } },
      tool: { name: "CodeQL" },
      created_at: "2026-01-02T00:00:00Z",
      html_url: "u",
    },
  ],
  [page(`${GH}/repos/me/data/secret-scanning/alerts?state=open`)]: [
    {
      number: 1,
      secret_type: "t",
      secret_type_display_name: "Token",
      secret: "s3cr3t",
      push_protection_bypassed: false,
      created_at: "c",
      html_url: "u",
    },
  ],
  [page(`${GH}/repos/me/secret/dependabot/alerts?state=open`)]: [],
  [page(`${GH}/repos/me/secret/code-scanning/alerts?state=open`)]: 403,
  [page(`${GH}/repos/me/secret/secret-scanning/alerts?state=open`)]: [],
  [`${OSV}GHSA-2c3f-4g5h-6j7m`]: { id: "GHSA-2c3f-4g5h-6j7m", summary: "bad", details: "d", affected: [] },
  [`${OSV}CVE-2026-1111`]: { id: "CVE-2026-1111", details: "x".repeat(2100) },
});

test("collectPrivate: alerts per unarchived repo, private repos, watched advisories, KEV and OSV, in the old format", async () => {
  const cfg = await config();
  const today = "2026-01-10";
  const calls = mock(routes(today));
  const { dest, snapshot, errors } = await collectPrivate(cfg, { today, token: "t", log: () => {} });
  assert.equal(dest, path.join(cfg.dir, "private", "2026-01-10.json"));
  assert.deepEqual(await readdir(path.join(cfg.dir, "private")), ["2026-01-10.json"]);
  assert.match(snapshot.collected_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00$/);
  assert.deepEqual(
    snapshot.org_repos.map((r) => r.name),
    ["secret"],
  );
  assert.deepEqual(Object.keys(snapshot.repos), ["data", "secret"]);
  assert.deepEqual(snapshot.kev, { released: "2026-01-09", count: 2 });

  const [d] = snapshot.repos.data.dependabot_alerts;
  assert.equal(d.kev_added, "2026-01-05");
  assert.equal(d.patched, "2.0");
  assert.equal(d.epss, 0.5);
  assert.equal(snapshot.repos.data.code_scanning_alerts[0].severity, "warning");
  // A secret's value is never kept.
  assert.deepEqual(snapshot.repos.data.secret_scanning_alerts, [
    { number: 1, type: "Token", push_protection_bypassed: false, created_at: "c", url: "u" },
  ]);
  assert.deepEqual(snapshot.repos.secret.code_scanning_alerts, { error: "HTTP 403" });
  assert.deepEqual(errors, ["code_scanning_alerts: HTTP 403"]);

  const watched = snapshot.advisories["npm/@x/server"];
  assert.deepEqual(
    watched.map((a) => a.ghsa),
    ["GHSA-2222-3333-4444"],
  );
  assert.equal(watched[0].kev_added, "2026-01-05");
  assert.deepEqual(watched[0].affected, [{ package: "@x/server", range: "< 2", patched: "2.0.0" }]);

  assert.deepEqual(Object.keys(snapshot.advisory_text), ["CVE-2025-2222", "CVE-2026-1111", "GHSA-2c3f-4g5h-6j7m"]);
  assert.deepEqual(snapshot.advisory_text["CVE-2025-2222"], { error: "not in OSV" });
  assert.equal(snapshot.advisory_text["CVE-2026-1111"].details.length, 2001);

  // GitHub calls carry the token; KEV and OSV don't.
  for (const c of calls) assert.equal(c.auth !== undefined, new URL(c.url).host === "api.github.com", c.url);
  // Written with sorted keys, as the Python collector did.
  const text = await readFile(dest, "utf8");
  assert.ok(
    text.indexOf('"advisories"') < text.indexOf('"advisory_text"') &&
      text.indexOf('"kev"') < text.indexOf('"org_repos"'),
  );
});

test("collectPrivate: a long list is read page by page, following the Link header", async () => {
  const cfg = await config();
  const many = Array.from({ length: 100 }, (_, i) => repo(`r${i}`, { archived: true }));
  const second = `${GH}/organizations/1/repos?type=all&per_page=100&after=abc`;
  const calls = mock({
    ...routes("2026-01-10"),
    [page(`${GH}/orgs/me/repos?type=all`)]: { body: many, next: second },
    [second]: [repo("data")],
  });
  const { snapshot } = await collectPrivate(cfg, { today: "2026-01-10", token: "t", log: () => {} });
  assert.ok(calls.some((c) => c.url === second));
  assert.deepEqual(Object.keys(snapshot.repos), ["data"]);
});

test("collectPrivate: refuses to write into the public snapshots' directory or below it, and needs a directory", async () => {
  const cfg = await config();
  mock({});
  for (const dir of [cfg.dataDir, path.join(cfg.dataDir, "private")])
    await assert.rejects(collectPrivate(cfg, { dir, token: "t" }), /refusing to write/);
  await assert.rejects(collectPrivate({ ...cfg, privateDir: null }, { token: "t" }), /needs a directory/);
});

test("osvRecord: a CVE adds Debian's fixed versions; neither record is an error", async () => {
  mock({
    [`${OSV}CVE-2026-1`]: {
      id: "CVE-2026-1",
      affected: [
        {
          package: { ecosystem: "PyPI", name: "a" },
          ranges: [{ events: [{ introduced: "0" }, { fixed: "2" }, { fixed: "1" }] }],
        },
      ],
    },
    [`${OSV}DEBIAN-CVE-2026-1`]: {
      id: "DEBIAN-CVE-2026-1",
      affected: [{ package: { ecosystem: "Debian:12", name: "a" }, ranges: [{ events: [{ fixed: "1-1" }] }] }],
    },
  });
  const r = await osvRecord("CVE-2026-1");
  assert.deepEqual(r.affected, [
    { ecosystem: "PyPI", package: "a", fixed: ["1", "2"] },
    { ecosystem: "Debian:12", package: "a", fixed: ["1-1"] },
  ]);
  assert.deepEqual(await osvRecord("GHSA-2222-3333-4444"), { error: "not in OSV" });
});

test("alertAdvisoryIds: ids from code scanning rules and descriptions and Dependabot advisories; errors skipped", () => {
  assert.deepEqual(
    alertAdvisoryIds({
      a: {
        code_scanning_alerts: [{ rule: "CVE-2024-12345", description: "and GHSA-2222-3333-4444" }],
        dependabot_alerts: { error: "HTTP 403" },
      },
      b: { dependabot_alerts: [{ ghsa: "GHSA-2222-3333-4444", cve: null }] },
    }),
    ["CVE-2024-12345", "GHSA-2222-3333-4444"],
  );
});

test("loadConfig: [[security_watch]] entries need ecosystem and package", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "hq-stats-"));
  await writeFile(path.join(dir, "hq.toml"), '[org]\ngithub = "me"\n\n[[security_watch]]\npackage = "x"\n');
  await writeFile(path.join(dir, "products.toml"), "[data]\n");
  assert.throws(() => loadConfig({ config: dir }), /security_watch/);
});
