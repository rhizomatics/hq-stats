// A repo's GitHub settings (src/collect.js's repoSettings), on each public repo's `github.settings`.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { repoSettings } from "../src/collect.js";

const API = "https://api.github.com/repos/me/data";
const headers = { Authorization: "Bearer t" };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Answers calls from `routes` (URL -> body, or a number for that status); anything else is a 404.
function mock(routes) {
  globalThis.fetch = async (url) => {
    const r = routes[url];
    if (r === undefined) return new Response('{"message":"Not Found"}', { status: 404 });
    if (typeof r === "number") return new Response("{}", { status: r });
    return new Response(JSON.stringify(r));
  };
}

const readme = (text) => ({ content: Buffer.from(text).toString("base64"), encoding: "base64" });
const info = {
  has_issues: true,
  has_discussions: true,
  has_wiki: false,
  has_projects: false,
  delete_branch_on_merge: true,
};

test("repoSettings: features, branch auto-delete, immutable releases and the README's badges", async () => {
  mock({
    [`${API}/readme`]: readme(
      "# Data\n\n[![managed by hq](https://x/badge.svg)](https://hq.example)\n[![PyPI](https://img/pypi)](https://pypi.org/p/data) ![plain image](a.png)\n",
    ),
    [`${API}/immutable-releases`]: { enabled: true, enforced_by_owner: false },
  });
  assert.deepEqual(await repoSettings(info, API, headers), {
    issues: true,
    discussions: true,
    wiki: false,
    projects: false,
    delete_branch_on_merge: true,
    immutable_releases: true,
    readme_badges: ["managed by hq", "PyPI"],
  });
});

test("repoSettings: immutable releases off is a 404; no README means no badges", async () => {
  mock({});
  const s = await repoSettings({ has_wiki: true }, API, headers);
  assert.equal(s.immutable_releases, false);
  assert.deepEqual(s.readme_badges, []);
  assert.equal(s.wiki, true);
  assert.equal(s.delete_branch_on_merge, null);
});

test("repoSettings: a token that can't read administration settings leaves immutable releases null", async () => {
  mock({ [`${API}/immutable-releases`]: 403 });
  assert.equal((await repoSettings(info, API, headers)).immutable_releases, null);
});
