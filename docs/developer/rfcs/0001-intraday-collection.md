# RFC 0001: Intraday collection, starting with GitHub Actions state

| Raised     | Status           | Closed | Implementation |
| ---------- | ---------------- | ------ | -------------- |
| 2026-12-17 | Ready for Review |        |                |

## Summary

`hq-stats collect` takes one snapshot a day: everything in one file, `<data_dir>/YYYY-MM-DD.json`. Some data reflects
the state right now and is worth refreshing more often. This RFC adds a second, lighter mode for that data,
`hq-stats collect --current`. It refreshes only state data, writes one file per domain under `<data_dir>/current/`,
and never touches the daily snapshot. Its first domain is **GitHub Actions state**: each workflow's state (red,
flapping, recovered or green) per public repo. Today HQ collects that with its own script, `build-actions.mjs`, which
then goes.

## Why

HQ's Deployments page shows the Actions state of every public repo, refreshed every 4 hours. HQ fetches it with its own
script. That's the last thing HQ still scans that belongs in hq-stats. It was kept out of the daily snapshot because a
day-old "is the build red?" isn't much use.

Measured on 2026-12-17, for the 24 public repos of the org:

| Run                                 | GitHub API calls | How often     | Per day |
| ----------------------------------- | ---------------- | ------------- | ------- |
| `hq-stats collect` (daily snapshot) | 289              | once          | 289     |
| HQ's `build-actions.mjs`            | 198              | every 4 hours | ~1,190  |

131 of the 198 are one call per rarely-run workflow, for its last 30 runs. These workflows had no run in the repo's
recent history (Dependabot updates, CodeQL, monthly jobs), and their state almost never changes between two runs 4
hours apart. The script starts from nothing every time.

Other state data doesn't need refreshing more often than daily, at least for HQ:

- Open discussions and issues are read by the support sweep at 05:40 UTC, an hour after the daily snapshot (from 04:23
  UTC). A 4-hourly refresh wouldn't give it anything newer.
- Releases are read by the release digest at 06:40 UTC, also after the snapshot.

So only Actions state needs the new mode now. The design leaves room for other domains, and they can join once
someone needs them.

## Design

### Two kinds of data

| Kind      | What                                                                | Examples                                          | Where                                                                                              |
| --------- | ------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Daily** | counters and series that need one reading per day to make a history | downloads, traffic, stars                         | the daily snapshot, as now                                                                         |
| **State** | what is true now; history is a side benefit                         | Actions state, open issues, discussions, releases | the daily snapshot for those already there; `current/<domain>.json` for domains collected intraday |

Nothing moves out of the daily snapshot. Its format doesn't change.

### `collect --current`

```
hq-stats collect                     # daily snapshot, as now; also refreshes every current/ domain
hq-stats collect --current           # only the current/ domains: current/actions.json
hq-stats collect --current actions   # named domains only
```

- Each domain file is replaced as a whole and carries its own `collected_at`. A failed run leaves the last good file in
  place and exits non-zero. It doesn't write an error over good data.
- A domain can keep what it needs to collect incrementally next time (below). If the file is missing, it starts from
  nothing, as the script does today, so losing it costs only one expensive run.
- Where `current/` is kept is the caller's choice. HQ keeps it in the Actions cache, as it keeps `actions.json` now, so
  no commits every 4 hours. Committing it also works, for an instance whose agents need to read it.

### Actions state, incrementally

The logic is `build-actions.mjs`'s, moved as it is: which runs count, red, flapping and recovered, failure streaks, and
Dependabot judged per ecosystem.

What changes is how runs are fetched. `current/actions.json` keeps, per repo, the last 7 days of each workflow's
counted runs (id, conclusion and dates: the flapping window), and each workflow's latest run even if it's older.
The next run then needs:

- **One call per repo** for runs since the last collect:
  `actions/runs?status=completed&exclude_pull_requests=true&created=>=<last collected_at minus 1 hour>`. The hour of
  overlap covers runs that were still going last time; runs are de-duplicated by id. The busiest repo had 28 runs in 4
  hours, so one page.
- **The workflow list per repo**, to notice workflows that were added or disabled, sent with the ETag from last time.
  GitHub doesn't count a `304 Not Modified` against the rate limit, and the list rarely changes.
- A rarely-run workflow's state carries over from the file. If it ran since the last collect, that run is in the
  repo's list above. A workflow is fetched on its own only when it's new.

Estimated cost of an intraday run: about 24 calls, plus up to 24 conditional ones that mostly don't count. That's
roughly 150 a day instead of ~1,190. The first run, or a run with no file, costs what the script costs now (~200).

### Workflow kinds

The script sorts workflows by what they're for: a build, a quality check, an admin job or a platform beta build. A red
quality check then never shows as a broken build. The file names it uses are HQ's own, so they become configuration,
with every workflow a build by default:

```toml
[stats.actions]
quality = ["codeql.yml", "scorecard.yml", "reusable-zizmor.yml", "dependabot-updates"]
admin = ["reusable-labels.yml", "collect.yml"]
beta = ["ha-beta.yml"]
```

Matched against the last part of the workflow's path, as now. Dependabot's update jobs are always judged per
ecosystem, whatever their kind.

### In `stats.json`

`actions` at the top level, keyed by repo like `security`:
`{ collectedAt, repos: { <repo>: { state, quality, admin, beta, workflows: [...], dependabot: [...] } } }`, with the
fields `actions.json` has now. It's null when no `current/actions.json` exists. Only public repos are listed, and
everything in it is visible on GitHub to anyone. `hq-stats build` reads the file whenever it runs, so a site build
after each intraday collect shows the new state.

## HQ after this

- `collect.mjs`: the `actions` job runs `hq-stats collect --current` instead of `build-actions.mjs`. The daily `stats`
  job is unchanged. `current/` goes in the Actions cache in place of `actions.json`.
- The Deployments page and catalogue read `actions` from `stats.json`. Each repo's line and URL are added on HQ's side,
  as the script does now.
- The `[stats.actions]` kinds move into `hq.toml`.
- `build-actions.mjs` goes. With it gone, and the releases fetch gone in hq#79, HQ's only GitHub calls of its own are
  for design documents.

## Not in this RFC

- **Other domains intraday.** Issues, discussions and releases can join `current/` when a reader needs them more often
  than daily. Each would come from the same calls the daily run makes.
- **One file per domain for the daily snapshot** (HQ's hq-data-from-stats project). `current/` is per domain from the
  start, but splitting the daily snapshot changes every reader of it, so it's a separate RFC.
- **Private repos and the public/private flag.** Actions state is collected for public repos only, as now.

## Questions for review

1. **Where HQ keeps `current/`.** The Actions cache (recommended: the same as today, no commit churn), or committed to
   `data/stats/current/`. Committing it would let agents read the Actions state, but would add a commit every 4 hours
   whenever a run finished.
2. **Kinds in `hq.toml`** (recommended), or hq-stats shipping HQ's lists as defaults. Defaults would suit other users
   of the shared admin workflows, but they're HQ's names.
3. **A failed intraday run keeps the last good file** (recommended), or writes the error, as the daily snapshot does.
   Keeping it means the page can show state that's hours old. The page already shows `collectedAt`, so a reader can
   tell.
