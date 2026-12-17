// Private data (RFC 0002, docs/developer/rfcs): what must not be published, collected by `hq-stats collect --private`
// into a directory of its own, never the public snapshots', and never read by `build`.
//
//   - every unarchived repo of the org, private ones included: its open Dependabot, code scanning and secret
//     scanning alerts (metadata and links only: a secret's value is never read)
//   - the org's private repos, so a new one can be spotted (the public ones are the daily snapshot's `org_repos`)
//   - reviewed GitHub advisories of the last 30 days for each package in `[[security_watch]]` (the platforms the
//     org's users run but the org doesn't patch), with EPSS, and when CISA's Known Exploited Vulnerabilities
//     catalog added them
//   - the advisory itself, from OSV, for every CVE or GHSA id in an open alert, for agents that can't reach OSV
//
// Alerts are private because they are unfixed findings: publishing them before they're fixed exposes users. The
// token needs read access to Dependabot alerts, code scanning alerts, secret scanning alerts and metadata; anything
// it can't read is recorded as { error }, as in the daily snapshot.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { githubToken, sortKeys } from "./collect.js";
import { get, HttpError } from "./http.js";

const API = "https://api.github.com";
// CISA's own GitHub copy of the catalog: public, and large.
const KEV_URL = "https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json";
const OSV_URL = "https://api.osv.dev/v1/vulns/";
const ADVISORY_DAYS = 30;
const ADVISORY_ID = /\b(CVE-\d{4}-\d{4,}|GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})\b/g;
const DETAILS_MAX = 2000;
// Code-point order, as Python's sorted().
const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

async function safe(fn) {
  try {
    return await fn();
  } catch (e) {
    return { error: e.message };
  }
}

const ghHeaders = (token) => ({ Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" });

// Every page of a list, following the Link header: the Dependabot alerts API takes cursors, not page numbers.
async function all(url, token) {
  const out = [];
  let next = `${url}${url.includes("?") ? "&" : "?"}per_page=100`;
  while (next) {
    const res = await get(next, { headers: ghHeaders(token), paged: true });
    out.push(...res.body);
    next = res.next;
  }
  return out;
}

const osvFetch = async (id) => {
  try {
    return await get(OSV_URL + encodeURIComponent(id));
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
};

const osvAffected = (v) =>
  (v.affected ?? [])
    .filter((a) => a.package)
    .map((a) => ({
      ecosystem: a.package.ecosystem ?? null,
      package: a.package.name ?? null,
      fixed: [
        ...new Set((a.ranges ?? []).flatMap((r) => (r.events ?? []).filter((e) => "fixed" in e).map((e) => e.fixed))),
      ].sort(byCodePoint),
    }))
    .slice(0, 12);

// One advisory from OSV, trimmed. For a CVE, Debian's record's fixed versions are added: they decide whether a
// container base image (Grype or Trivy alerts) can be patched.
export async function osvRecord(id) {
  const v = await osvFetch(id);
  const debian = id.startsWith("CVE-") ? await osvFetch(`DEBIAN-${id}`) : null;
  if (!v && !debian) return { error: "not in OSV" };
  const main = v ?? debian;
  const details = main.details ?? "";
  return {
    source: main.id,
    summary: main.summary ?? null,
    details: details.slice(0, DETAILS_MAX) + (details.length > DETAILS_MAX ? "…" : ""),
    aliases: main.aliases ?? [],
    severity: (main.severity ?? []).map((s) => s.score ?? null),
    published: main.published ?? null,
    modified: main.modified ?? null,
    affected: [...osvAffected(main), ...(v && debian ? osvAffected(debian) : [])],
    references: (main.references ?? []).map((r) => r.url).slice(0, 8),
  };
}

// The CVE and GHSA ids in open alerts: code scanning rules and descriptions, Dependabot's advisories.
export function alertAdvisoryIds(repos) {
  const ids = new Set();
  for (const entry of Object.values(repos)) {
    for (const [key, fields] of [
      ["code_scanning_alerts", ["rule", "description"]],
      ["dependabot_alerts", ["ghsa", "cve"]],
    ]) {
      if (!Array.isArray(entry[key])) continue;
      for (const a of entry[key])
        for (const m of fields
          .map((f) => a[f] ?? "")
          .join(" ")
          .matchAll(ADVISORY_ID))
          ids.add(m[1]);
    }
  }
  return [...ids].sort(byCodePoint);
}

async function watchedAdvisories(ecosystem, pkg, kevAdded, token, today) {
  const since = new Date(Date.parse(today) - ADVISORY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const query = `type=reviewed&ecosystem=${ecosystem}&affects=${encodeURIComponent(pkg)}`;
  const list = await get(`${API}/advisories?${query}&sort=published&per_page=100`, { headers: ghHeaders(token) });
  return list
    .filter((a) => a.published_at >= since && !a.withdrawn_at && a.vulnerabilities.some((v) => v.package.name === pkg))
    .map((a) => ({
      ghsa: a.ghsa_id,
      cve: a.cve_id ?? null,
      severity: a.severity,
      cvss: a.cvss?.score ?? null,
      epss: a.epss?.percentage ?? null,
      kev_added: kevAdded.get(a.cve_id) ?? null,
      summary: a.summary,
      published_at: a.published_at,
      affected: a.vulnerabilities.map((v) => ({
        package: v.package.name,
        range: v.vulnerable_version_range ?? null,
        patched: v.first_patched_version ?? null,
      })),
      url: a.html_url,
    }));
}

const dependabotAlerts = async (repo, kevAdded, token) =>
  (await all(`${API}/repos/${repo}/dependabot/alerts?state=open`, token)).map((a) => ({
    number: a.number,
    severity: a.security_advisory.severity,
    package: a.security_vulnerability.package.name,
    ecosystem: a.security_vulnerability.package.ecosystem,
    manifest: a.dependency.manifest_path ?? null,
    relationship: a.dependency.relationship ?? null,
    scope: a.dependency.scope ?? null,
    summary: a.security_advisory.summary,
    ghsa: a.security_advisory.ghsa_id,
    cve: a.security_advisory.cve_id ?? null,
    epss: a.security_advisory.epss?.percentage ?? null,
    kev_added: kevAdded.get(a.security_advisory.cve_id) ?? null,
    patched: a.security_vulnerability.first_patched_version?.identifier ?? null,
    created_at: a.created_at,
    url: a.html_url,
  }));

const codeScanningAlerts = async (repo, token) =>
  (await all(`${API}/repos/${repo}/code-scanning/alerts?state=open`, token)).map((a) => ({
    number: a.number,
    rule: a.rule.id,
    severity: a.rule.security_severity_level || a.rule.severity || null,
    description: a.rule.description ?? null,
    path: a.most_recent_instance.location.path ?? null,
    tool: a.tool.name,
    created_at: a.created_at,
    url: a.html_url,
  }));

// Metadata only: the secret itself is never read.
const secretScanningAlerts = async (repo, token) =>
  (await all(`${API}/repos/${repo}/secret-scanning/alerts?state=open`, token)).map((a) => ({
    number: a.number,
    type: a.secret_type_display_name || a.secret_type || null,
    push_protection_bypassed: a.push_protection_bypassed ?? null,
    created_at: a.created_at,
    url: a.html_url,
  }));

// `dir` (default `[stats] private_dir`) must be neither the public snapshots' directory nor inside it.
export async function collectPrivate(
  cfg,
  {
    dir = cfg.privateDir,
    today = new Date().toISOString().slice(0, 10),
    token = githubToken(),
    log = console.log,
  } = {},
) {
  if (!dir) throw new Error("collect --private needs a directory: --out <dir>, or [stats] private_dir");
  const org = cfg.org.github;
  const publicDir = cfg.dataDir;
  const inside = (child, parent) => {
    const rel = path.relative(parent, child);
    return !rel || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  if (publicDir && inside(path.resolve(dir), path.resolve(publicDir)))
    throw new Error(`the private directory ${dir} is in the public snapshots' ${publicDir}: refusing to write`);

  const kev = await safe(() => get(KEV_URL, { timeout: 120_000 }));
  const kevAdded = new Map((kev.vulnerabilities ?? []).map((v) => [v.cveID, v.dateAdded]));
  const repos = await all(`${API}/orgs/${org}/repos?type=all`, token);
  const out = {
    collected_at: new Date().toISOString().replace(/\.\d+Z$/, "+00:00"),
    // Private repos only: the public ones are the daily snapshot's `org_repos`.
    org_repos: repos
      .filter((r) => r.visibility !== "public")
      .map((r) => ({
        name: r.name,
        archived: r.archived,
        fork: r.fork,
        visibility: r.visibility,
        created_at: r.created_at,
        pushed_at: r.pushed_at,
        description: r.description,
      })),
    kev: kev.error ? { error: kev.error } : { released: kev.dateReleased, count: kev.count },
    advisories: {},
    repos: {},
  };
  for (const w of cfg.securityWatch)
    out.advisories[`${w.ecosystem}/${w.package}`] = await safe(() =>
      watchedAdvisories(w.ecosystem, w.package, kevAdded, token, today),
    );
  for (const r of repos.filter((x) => !x.archived)) {
    const full = `${org}/${r.name}`;
    out.repos[r.name] = {
      dependabot_alerts: await safe(() => dependabotAlerts(full, kevAdded, token)),
      code_scanning_alerts: await safe(() => codeScanningAlerts(full, token)),
      secret_scanning_alerts: await safe(() => secretScanningAlerts(full, token)),
    };
  }
  out.advisory_text = {};
  for (const id of alertAdvisoryIds(out.repos)) out.advisory_text[id] = await safe(() => osvRecord(id));

  const dest = path.join(dir, `${today}.json`);
  await mkdir(dir, { recursive: true });
  await writeFile(dest, `${JSON.stringify(sortKeys(out), null, 1)}\n`);
  const sections = [...Object.values(out.repos), out.advisories, { kev: out.kev }];
  const errors = [
    ...new Set(
      sections.flatMap((e) =>
        Object.entries(e)
          .filter(([, v]) => v?.error)
          .map(([k, v]) => `${k}: ${v.error}`),
      ),
    ),
  ].sort(byCodePoint);
  log(`wrote ${dest}${errors.length ? `; errors: ${errors.join("; ")}` : ""}`);
  return { dest, snapshot: out, errors };
}
