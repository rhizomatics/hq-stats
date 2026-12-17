# RFC 0002: Private collection: security alerts and private repos

| Raised     | Status                | Closed | Implementation                        |
| ---------- | --------------------- | ------ | ------------------------------------- |
| 2026-12-17 | Partially Implemented |        | hq-stats 0.8.0; HQ's switch to follow |

## Summary

`hq-stats collect --private` writes what must never be published to a directory of its own: the open security alerts
of every repo of the org, the org's private repos, and advisories for platform packages the org's users run. It never
writes into the public data directory, and `build` never reads it. It replaces HQ's `collect_github.py`, the last
scanner HQ runs outside hq-stats, and keeps that script's file format, so the agents reading it carry on unchanged.

## Why

hq-stats collects everything public about the org's repos. HQ still runs its own Python script, daily, for the rest:

- **Security alerts**: open Dependabot, code scanning and secret scanning alerts per repo. These are unfixed findings,
  so they can't go anywhere public, and the token that reads them needs scopes the public collect doesn't.
- **Private repos**: so a new one is noticed. The public ones are the daily snapshot's `org_repos`.
- **Watched advisories**: reviewed GitHub advisories of the last 30 days for packages listed in `[[security_watch]]`
  (the platforms users run but the org doesn't patch, so Dependabot never raises them), with EPSS scores, and the date
  CISA's Known Exploited Vulnerabilities (KEV) catalog added them.
- **Advisory text**: the OSV record for each CVE or GHSA id in an open alert, with Debian's fixed versions for a
  CVE, for agents that can't reach OSV themselves.

Two collectors mean two places to fix GitHub API changes, two retry policies and two kinds of config reading. Any
org using hq-stats has the same need, and the alert APIs need the same care as the public ones (pagination, retries,
recording an unreadable source as an error rather than failing the run).

## Design

- **Separation by visibility, not by domain.** One file a day, `<dir>/YYYY-MM-DD.json`, with everything private.
  The directory is `--out <dir>` or `[stats] private_dir`. It is refused if it's the public data directory or any
  folder inside it, so a mistake can't commit alerts into a published folder. Where it lives is up to the caller: HQ
  keeps it in its private repo.
- **The same format as `collect_github.py`** (documented in [data-format.md](../../data-format.md#private-snapshot)),
  with sorted keys and one-space indent, so a day's diff stays small. Parity was checked against the script's output
  for the org on 2026-12-17: identical but for the time and the error wording (`HTTP 403` rather than
  `HTTP 403: Forbidden`).
- **Every page of every list**, following GitHub's `Link` header. The Dependabot alerts API takes cursors and rejects
  page numbers, and the script read only the first 100 of each list.
- **A secret's value is never read.** Secret scanning alerts keep type, number, date, URL and whether push
  protection was bypassed.
- **`[[security_watch]]`** is read from `hq.toml`: `ecosystem` (the advisory API's name: `pip`, `npm`, …) and
  `package` are required; other keys (HQ's `area`) are left for the caller.
- **Not part of `collect`.** It needs a token with alert scopes, and its output must go somewhere private, so it is a
  separate run, never implied by the daily one.

## Not done

- **A file per domain for the public snapshot.** Considered with this RFC and dropped. The daily file is about
  200 KB, the whole history packs to 0.3 MB in git, and `build` reads it all in half a second. Intraday data already
  has its own files (RFC 0001). The split that matters is by visibility, which this RFC makes. Splitting by domain would
  be a breaking format change for every reader, for no gain at this size.
- **Alerts in `stats.json`.** Counts of open alerts could be public one day (some projects publish them), but that's
  a decision per org, not a default.
