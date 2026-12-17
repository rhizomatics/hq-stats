// The last 31 days' releases per repo (src/collect.js's recentReleases), and per component in stats.json.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { aggregate } from "../src/aggregate.js";
import { collect, recentReleases } from "../src/collect.js";
import { fromLayout, loadConfig } from "../src/config.js";

const API = "https://api.github.com/repos/me/data";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const rel = (tag, published_at, extra = {}) => ({
  tag_name: tag,
  name: tag.toUpperCase(),
  published_at,
  html_url: `https://github.com/me/data/releases/tag/${tag}`,
  prerelease: false,
  draft: false,
  assets: [],
  ...extra,
});

test("recentReleases: from the day 31 days before today, newest first; drafts out, pre-releases flagged, name falls back to the tag", () => {
  const list = recentReleases(
    [
      rel("v1", "2025-11-30T23:00:00Z"), // 32 days before: out
      rel("v2", "2025-12-01T00:00:00Z"), // from midnight 31 days before, so "the last 31 days" read at any time today
      rel("v4", "2026-01-01T09:00:00Z", { name: "" }),
      rel("v3b1", "2025-12-20T10:00:00Z", { prerelease: true }),
      rel("v5", "2026-01-01T10:00:00Z", { draft: true }),
      rel("v6", null, { draft: true }), // a draft has no published_at
    ],
    "2026-01-01",
  );
  assert.deepEqual(
    list.map((r) => [r.tag, r.name, r.prerelease]),
    [
      ["v4", "v4", false],
      ["v3b1", "V3B1", true],
      ["v2", "V2", false],
    ],
  );
  assert.deepEqual(list[0], {
    tag: "v4",
    name: "v4",
    date: "2026-01-01T09:00:00Z",
    url: "https://github.com/me/data/releases/tag/v4",
    prerelease: false,
  });
});

test("collect: releases from the same call as release_assets", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "hq-stats-"));
  const cfg = { ...fromLayout({ hq: { org: { github: "me" } }, products: { data: {} } }), dataDir: dir };
  const calls = [];
  const routes = {
    [API]: { private: false },
    [`${API}/releases?per_page=100`]: [rel("v2", "2026-01-01T10:00:00Z"), rel("v1", "2025-06-01T10:00:00Z")],
  };
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (!(url in routes)) return new Response('{"message":"Not Found"}', { status: 404 });
    return new Response(JSON.stringify(routes[url]));
  };
  process.env.GITHUB_TOKEN ??= "t";
  const gh = (await collect(cfg, { today: "2026-01-02", log: () => {} })).snapshot.repos.data.github;
  assert.deepEqual(
    gh.releases.map((r) => r.tag),
    ["v2"],
  );
  assert.deepEqual(Object.keys(gh.release_assets), ["v2", "v1"]);
  assert.equal(calls.filter((u) => u.includes("/releases")).length, 1);
});

test("build: a component's releases across its repos, each with its repo, newest first; null with no list", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "hq-stats-"));
  await writeFile(path.join(dir, "hq.toml"), '[org]\ngithub = "me"\n');
  await writeFile(path.join(dir, "products.toml"), '[data]\nrepos = ["data", "data-ui"]\n\n[other]\n');
  await mkdir(path.join(dir, "data", "stats"), { recursive: true });
  const github = (releases) => ({ stars: 1, views: [], clones: [], release_assets: {}, ...(releases && { releases }) });
  const r = (tag, date) => ({ tag, name: tag, date, url: `u/${tag}`, prerelease: false });
  const snapshot = {
    repos: {
      data: { github: github([r("v2", "2026-01-03T00:00:00Z"), r("v1", "2026-01-01T00:00:00Z")]) },
      "data-ui": { github: github([r("ui-1", "2026-01-02T00:00:00Z")]) },
      other: { github: github() }, // a snapshot from before 0.6.0
    },
  };
  await writeFile(path.join(dir, "data", "stats", "2026-01-03.json"), JSON.stringify(snapshot));
  const quiet = () => {};
  const { components } = await aggregate(loadConfig({ config: dir }), { live: false, log: quiet, warn: quiet });
  const byId = Object.fromEntries(components.map((c) => [c.id, c.releases]));
  assert.deepEqual(
    byId.data.map((x) => [x.repo, x.tag]),
    [
      ["data", "v2"],
      ["data-ui", "ui-1"],
      ["data", "v1"],
    ],
  );
  assert.deepEqual(byId.data[0], { repo: "data", ...r("v2", "2026-01-03T00:00:00Z") });
  assert.equal(byId.other, null);
});
