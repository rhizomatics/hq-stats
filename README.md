<img src="https://raw.githubusercontent.com/rhizomatics/hq-stats/main/docs/brand/logo.svg" alt="hq stats" width="96" align="right">

[![Rhizomatics Open Source](https://img.shields.io/badge/rhizomatics%20open%20source-lightseagreen)](https://github.com/rhizomatics) [![managed by hq](https://raw.githubusercontent.com/rhizomatics/hq/main/assets/badge-managed-by-hq.svg)](https://hq.rhizomatics.org.uk/) [![npm version](https://img.shields.io/npm/v/@rhizomatics/hq-stats.svg)](https://www.npmjs.com/package/@rhizomatics/hq-stats)
[![npm downloads](https://img.shields.io/npm/dm/@rhizomatics/hq-stats.svg)](https://www.npmjs.com/package/@rhizomatics/hq-stats)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://github.com/rhizomatics/hq-stats/blob/main/LICENSE)

# hq-stats

Usage stats for open source projects, from every channel they publish to, with public pages or raw JSON.
No AI, no cookies, no accounts beyond the tokens you already have. Support for common tools and registries such as GitHub, PyPi, NPMJS and GoatCounter, and specific support for **Home Assistant** and **SignalK** developers.

Designed as part of [HQ](https://hq.rhizomatics.org.uk/usage/), a central product oriented management repo for developing multiple open source projects, supporting agentic and scripted product tooling. `hq-stats` can also be used completely standalone, either as a pure headless collector, or combined with its _astro_/_starlight_ web UI integration.

- **Downloads**: PyPI, npm, GitHub Container Registry, Home Assistant Marketplace (previously known as HACS),release downloads
- **Installs**: Home Assistant's public analytics for custom integrations
- **GitHub**: stars, repo page views and clones (GitHub keeps 14 days; hq-stats snapshots them daily so they're kept)
- **Websites**: page views from [GoatCounter](https://www.goatcounter.com/), which needs no cookie banner
- **Platform ratings**: Home Assistant's Integration Quality Scale (the level each integration declares, and the
  level its own `quality_scale.yaml` adds up to) and the SignalK plugin registry's score, badges and test status
- **Community**: projects other people build on yours (plugins, cards, add-ons), from their public figures only,
  shown on their own page and never added to your totals
- **Repo health**: open issues by type, open discussions, recent releases, public security posture and repo settings;
  optionally GitHub Actions state, and security alerts kept in a private directory

See it in context at the [Rhizomatics HQ](https://hq.rhizomatics.org.uk/usage/), with the page views and downloads across all of the supported page analytics and download types. Use it as part of your own HQ, integrate the results pages into your own site, or just use the JSON results for your own analytics. It works fine with a personal GitHub account, or a GitHub organization.

![Downloads page of the Rhizomatics HQ: a weekly bar chart of downloads across all components, stacked by channel (HACS / Marketplace, npm, PyPI, container pulls)](https://raw.githubusercontent.com/rhizomatics/hq-stats/main/docs/images/rhizo_stats_example.png)

## How it works

1. You list your products in `products.toml`, each with its repos and the artefacts it publishes (a PyPI
   package, a container image, a website...), and your org in `hq.toml`.
2. A scheduled GitHub Actions workflow runs `hq-stats collect` once a day and commits a snapshot
   (`data/stats/YYYY-MM-DD.json`) to your repo.
3. `hq-stats build` turns the snapshots into one public aggregate, `stats.json`.
4. Show it with the built-in pages (an Astro/Starlight integration, publishable on GitHub Pages), or use
   `stats.json` in your own pages.

Everything is assumed public: private repos are skipped (apart from `collect --private`, below, which writes to a
directory of its own), and nothing about your visitors is stored beyond GitHub's and GoatCounter's counts. GitHub's
top referrers and popular paths are only collected with `[stats] traffic_sources = true`. If you want your figures
private, keep the repo holding them private.

## Set up

hq-stats needs Node.js 22.13 or later. There's nothing to install for the daily collection: the workflow below runs
it with `npx`. To run it locally, use `npx @rhizomatics/hq-stats <command>`, or `npm install @rhizomatics/hq-stats`
in a project of your own (the pages need it there anyway, see [Pages](#pages)).

### Configuration

Two files, plus an optional third, in the same directory (the repo's root, usually):

```toml
# hq.toml: the org, and optionally stats settings and product lines
[org]
github = "my-org" # GitHub org, or your own user name, that owns the repos
name = "My Org" # display name

[stats] # optional; paths relative to this file
data_dir = "data/stats" # snapshots (default)
out = "data/stats.json" # the aggregate `build` writes (default: next to data_dir)
traffic_sources = false # true also publishes GitHub's top referrers and popular paths (see below)
current = [] # ["actions"] also keeps GitHub Actions state per repo, refreshed as often as you like (see below)
private_dir = "../my-private-repo/data/github" # where collect --private writes (see below); never inside data_dir

[[security_watch]] # optional, any number: packages your users run but you don't patch; collect --private reads their advisories
ecosystem = "npm" # the GitHub advisory API's name: pip, npm, …
package = "some-platform"

[stats.actions] # optional: what workflows are for, by file name; any other is a build
quality = ["codeql.yml", "scorecard.yml"] # security and dependency checks
admin = ["labels.yml"] # upkeep, such as label sync
beta = ["beta.yml"] # tests against a platform's next release, expected to break sometimes

[lines.libraries] # optional: product lines, the headings products are listed under, in display order
name = "Libraries"

[lines.org]
name = "Organisation"
kind = "org" # your own sites: shown under page views only, never counted as products
```

```toml
# products.toml: one table per product, keyed by its slug
[my-library]
line = "libraries"
significance = "major" # optional
artefacts.pypi = "my-library" # PyPI package
artefacts.npm = "@my-org/my-lib" # npm package
artefacts.ghcr = "my-image" # container image under ghcr.io/<org>/
artefacts.homeassistant_marketplace_integration = { asset = "my_integration.zip", domain = "my_integration" }
artefacts.website = { goatcounter = "my-library-docs" } # GoatCounter site code for its website

[homepage]
line = "org"
repos = [".github"] # the repos it's built in; default: the slug
artefacts.website = { goatcounter = "my-org" }
```

```toml
# community.toml (optional): projects other people build on yours, one table each
[my-library-card]
repo = "someone/my-library-card" # owner/name on GitHub
author = "someone" # GitHub login (default: the repo's owner)
extends = "my-library" # which of your products it builds on
# relation = "extends" # optional: "extends" (default, built on it), "collaborates" (each explicitly supports the
#                        other) or "recommended" (someone else's project you recommend using with it)
artefacts.homeassistant_marketplace_frontend = { asset = "my-library-card.js" }
```

**Products** are what users install or visit. The slug is the product's name in the pages (`/usage/<slug>/`)
and defaults to its repo's name; a product built in several repos lists them in `repos`, and its GitHub figures
are summed. Each repo belongs to one product. Other fields: `description` (used until the first snapshot has one),
`lifecycle` (`active`, the default; `experimental`, shown but not counted as a product; `archived`, left off the
pages), `public = false` (left out), `platform` (what it runs on, e.g. `homeassistant`; a line can set a default
and an artefact can override it), `significance = "major"` (marks it `major` in `stats.json`, for your own pages;
the built-in pages don't use it).

**Artefacts** are how a product is delivered, keyed by name. The name is also the distribution unless the artefact
says `distribution =`, so a product with two of a kind names them (`firmware`, `daemon`). A string is the
package name. hq-stats counts these distributions and ignores any others:

| Distribution                            | Fields                                 | Counted                                          |
| --------------------------------------- | -------------------------------------- | ------------------------------------------------ |
| `pypi`, `npm`                           | `package`                              | downloads                                        |
| `ghcr`                                  | `package`: the image under ghcr.io/org | pulls                                            |
| `homeassistant_marketplace_integration` | `asset`, `domain`                      | HACS downloads of the release asset; HA installs |
| `homeassistant_marketplace_frontend`    | `asset` (a card's `.js`)               | HACS downloads of the release asset              |
| `website`                               | `goatcounter`: the site code           | page views                                       |
| `release_stats`                         | `tags`, `repo`                         | downloads of rolling release assets              |

`release_stats` is for "rolling" GitHub releases whose assets are replaced on every upload (`gh release upload
--clobber`), which restarts GitHub's own download count. Each release listed in `tags` keeps its running totals in
a `download-stats.json` asset, written by your publishing workflow just before it replaces the files (format and
an example script in the [release download stats format](https://github.com/rhizomatics/hq-stats/blob/main/docs/data-format.md#release-download-stats-download-statsjson)).
`repo` is where the releases are, default the product's first repo; another repo is only read when it's public.
A tag, or a list of them, is the shorthand:

```toml
[signalk-router-data]
artefacts.release_stats = ["nws-currents-latest", "dcsm-currents-latest"]
# or: artefacts.release_stats = { tags = [...], repo = "other-repo" }
```

A product that's been renamed keeps its history with `formerly`. Each field takes one name or a list:

- `formerly = { name = "old-repo" }` on the product: the repo's name before the rename. Snapshots from before
  then are read under the new one.
- `formerly = { asset = "old_name.zip" }` on an artefact: the release asset's old name. Older releases keep it, so
  both are counted. Likewise `package` (the old package's downloads are added) and `domain` (its installs are).

Community projects are collected from public sources only (stars, releases, downloads; no traffic, which only
their authors can see), stored under `community` in the snapshots and the aggregate, and shown on a Community page.
Entries with `kind = "blog"`, or without a `repo`, are ignored, so the file can list other things too.

Anything else in the files is left alone, so they can hold your own settings too.

### From repos.toml

Before 0.3.0 the configuration was one `repos.toml`. It's still read, with a notice, until at least 1.0 and not
before 2027-06-01. `hq-stats migrate` writes the new files from it, next to it (or `--out <dir>`): families become
lines (`meta` a line with `kind = "org"`), `upstream` becomes `platform`, `category` becomes `significance`,
`lifecycle` and `public`, and the channel fields become artefacts. Comments aren't carried over. Check the files,
then delete `repos.toml`: `hq.toml` is read first once it exists. Snapshots and page URLs don't change, except a
repo whose name isn't a valid slug (`.github` becomes `github`; rename it as you like with `repos`).

### Tokens

- `GITHUB_TOKEN` (or `GH_TOKEN`): a fine-grained token for your repos with **Metadata: read** and
  **Administration: read** (GitHub's traffic API needs the latter). Create it under the organisation as resource
  owner, or your own account for personal repos. Locally, a logged-in `gh` CLI works too.
- `GOATCOUNTER_TOKEN` (optional): a GoatCounter API key with **Read statistics**.

GitHub shows a repo's top referrers and popular paths only to people with push access, so hq-stats leaves them
out unless `[stats] traffic_sources = true`. They need the same **Administration: read** as the rest of the traffic
API. Turning it off again stops `build` publishing what was collected before.

### Daily workflow

Copy [examples/collect-stats.yml](https://github.com/rhizomatics/hq-stats/blob/main/examples/collect-stats.yml)
to `.github/workflows/` in the repo with your `hq.toml`, and add the secrets it names (as `STATS_TOKEN` and
`GOATCOUNTER_TOKEN`). It runs on a schedule and by hand, never on pull requests. Run it once by hand to check: it
commits `data/stats/<today>.json` and `data/stats.json`.

GitHub only keeps 14 days of traffic, so history starts with your first snapshot; download counters that only
give a lifetime total (HACS, GHCR) show daily figures from the second.

### Actions state, more often

With `[stats] current = ["actions"]`, `collect` also writes `data/stats/current/actions.json`: each public repo's
GitHub Actions workflows, judged red, flapping, recovered or green, and `build` adds it to `stats.json` as `actions`.
To refresh it more often than daily, run `hq-stats collect --current` on its own schedule, for example every few
hours: it leaves the daily snapshot alone. It keeps the last week's runs in the file and asks GitHub only for what's
new since, so a run costs about one or two API calls per repo; keep the file between runs (commit it, or keep it in
the Actions cache). Without the file it starts again from nothing, which costs around eight calls per repo. A repo
that can't be read keeps its last state, and the command exits 1.

`[stats.actions]` sorts workflows by what they're for, so a failing security scan never shows as a broken build:
each kind gets a state of its own. Without it, every workflow is a build.

### Security alerts, kept private

`hq-stats collect --private` writes what must not be published to `[stats] private_dir` (or `--out <dir>`), one file
a day: the open Dependabot, code scanning and secret scanning alerts of every repo in the org, private ones included
(never a secret's value), your private repos, and the last 30 days' advisories for each `[[security_watch]]` package,
with EPSS, CISA's known-exploited date and OSV's text for each advisory. It refuses to write in or under the data
directory, and `build` never reads it: keep it in a private repo. Its token needs read access to Dependabot alerts,
code scanning alerts and secret scanning alerts; anything it can't read is recorded as an error and the rest is kept.
Its format is in [Data formats: private snapshot](https://github.com/rhizomatics/hq-stats/blob/main/docs/data-format.md#private-snapshot).

### Pages

In an Astro site with [Starlight](https://starlight.astro.build/):

```js
// astro.config.mjs
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import hqStats from "@rhizomatics/hq-stats/astro";
import { usageSidebar } from "@rhizomatics/hq-stats/sidebar";

const options = { config: ".." }; // the directory with hq.toml; also: stats (path to stats.json), base (default 'usage')

export default defineConfig({
  integrations: [
    starlight({ title: "My Org", sidebar: [{ label: "Usage", items: usageSidebar(options) }] }),
    hqStats(options),
  ],
});
```

Run `hq-stats build` before `astro build`. The pages are mounted at `/usage/` (Downloads), `/usage/page-views/`,
`/usage/<product>/` and, when there are community projects, `/usage/community/`. They need `chart.js`
installed alongside.

For a site with nothing else, copy [examples/standalone](https://github.com/rhizomatics/hq-stats/blob/main/examples/standalone)
to `site/` next to your `hq.toml`, set `site` (and `base`, for a project site such as `https://<owner>.github.io/<repo>/`) in its
`astro.config.mjs`, and run `npm install` there. To publish it on GitHub Pages, copy
[examples/publish-stats.yml](https://github.com/rhizomatics/hq-stats/blob/main/examples/publish-stats.yml)
to `.github/workflows/` and set Pages' source to "GitHub Actions" in the repo's settings.

The standalone example uses the hq-stats logo and colours (`@rhizomatics/hq-stats/brand/logo.svg`,
`@rhizomatics/hq-stats/theme.css`); swap in your own logo and drop `theme.css` to use your colours. Chart colours
are CSS variables (`--viz-1` … `--viz-4`, `--viz-text`, …) you can override in your own CSS.

### Raw data

`stats.json` and the daily snapshots are documented in
[Data formats](https://github.com/rhizomatics/hq-stats/blob/main/docs/data-format.md). Both are versioned with the package; a breaking change to either is a major version.

## Commands

```text
hq-stats collect   snapshot every public repo of every product (run daily), then refresh [stats] current
hq-stats collect --current [domain...]
                   refresh only the current domains (default: [stats] current), as often as you like
hq-stats collect --private [--out <dir>]
                   snapshot security alerts, private repos and watched advisories to [stats] private_dir
hq-stats build     write stats.json from the snapshots
hq-stats migrate   write hq.toml, products.toml and community.toml from a repos.toml

  --config <path>   the directory with hq.toml, or a repos.toml
                    (default: $HQ_CONFIG, $REPOS_TOML, then . and ..; hq.toml before repos.toml)
  --data <dir>      snapshot directory
  --legacy <file>   history from the retired hacs-downloads site (default: [stats] legacy_hacs)
  --out <path>      where build writes stats.json; collect --private, its snapshots; migrate, the new files
  --offline         build from snapshots only, without live npm, PyPI and Home Assistant calls
  --force           migrate over existing files
```

## What the numbers mean

None of the counters counts people. Downloads include updates, CI and mirrors; Home Assistant installs only cover
installations that opted in to analytics; GitHub's traffic includes bots; GoatCounter counts one view per page per
visitor session. The pages say this next to each figure.

## Troubleshooting

- **`needs GITHUB_TOKEN (or GH_TOKEN, or a logged-in gh CLI)`**: `collect` found no token. In the workflow, check the
  `STATS_TOKEN` secret exists; locally, export `GITHUB_TOKEN` or run `gh auth login`.
- **`no hq.toml or repos.toml found (tried …); pass --config`**: run from the directory with `hq.toml`, or one
  directly inside it such as `site/`, or pass `--config <dir>`, or set `HQ_CONFIG`.
- **`views` and `clones` are `{ "error": "HTTP 403" }` in a snapshot**: the token lacks **Administration: read**. The
  rest of the snapshot is still written; one failed source never loses the others.
- **`"error": "no GOATCOUNTER_TOKEN"`**: a product has a `website` artefact but the GoatCounter secret isn't set.
- **`org_repos` is `HTTP 404` with a personal account as `[org] github`**: fixed in 0.9.1: pin that version or
  later in the workflow.
- **Daily figures for HACS, GHCR or `release_stats` show "–"**: those sources only give a lifetime total, so daily
  figures start from the second snapshot.
- **The pages say "No stats yet"**: run `hq-stats build` before `astro build` (the standalone example's `npm run
  build` does both).

## Licence

Apache 2.0.
