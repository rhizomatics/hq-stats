#!/usr/bin/env node
// hq-stats: collect daily usage snapshots and build the public aggregate behind the Usage pages.
import path from "node:path";
import { parseArgs } from "node:util";
import { aggregate, collect, collectCurrent, collectPrivate, loadConfig, migrate } from "../src/index.js";

const HELP = `Usage: hq-stats <command> [options]

Commands:
  collect   snapshot every public repo of every product to <data_dir>/YYYY-MM-DD.json (run daily), then
            refresh the domains [stats] current lists
  collect --current [domain...]
            refresh only those domains (default: [stats] current) in <data_dir>/current/, as often as you like;
            the daily snapshot is left alone. Domains: actions (GitHub Actions state per repo)
  collect --private [--out <dir>]
            snapshot what must not be published (security alerts of every repo, private repos, advisories for
            [[security_watch]]) to <dir>/YYYY-MM-DD.json (default: [stats] private_dir); never the data dir
  build     write the public aggregate (stats.json) from the snapshots, for the pages or your own use
  migrate   write hq.toml, products.toml and community.toml from a repos.toml (into its directory, or --out)

Options:
  --config <path>   the directory with hq.toml + products.toml, or a repos.toml
                    (default: $HQ_CONFIG, $REPOS_TOML, then . and .., hq.toml before repos.toml)
  --data <dir>      snapshot directory (default: [stats] data_dir, or data/stats next to repos.toml)
  --legacy <file>   history from the retired hacs-downloads site (default: [stats] legacy_hacs)
  --out <path>      build: where stats.json goes (default: [stats] out, or stats.json beside the data dir);
                    collect --private: the private snapshot directory (default: [stats] private_dir);
                    migrate: the directory for the new files (default: repos.toml's)
  --offline         build without live npm, PyPI and Home Assistant calls (snapshot figures only)
  --force           migrate: overwrite existing files
  -h, --help        this help

Tokens: GITHUB_TOKEN (or GH_TOKEN, or a logged-in gh CLI); GOATCOUNTER_TOKEN for page views.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string" },
    data: { type: "string" },
    legacy: { type: "string" },
    out: { type: "string" },
    offline: { type: "boolean", default: false },
    current: { type: "boolean", default: false },
    private: { type: "boolean", default: false },
    force: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

const [command] = positionals;
if (values.help || !command) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}

try {
  if (command === "migrate") await migrate({ config: values.config, out: values.out, force: values.force });
  else if (command === "collect" && values.private) {
    if (values.current) throw new Error("--private and --current don't mix");
    const { out, ...rest } = values;
    const cfg = loadConfig(rest);
    await collectPrivate(cfg, out ? { dir: path.resolve(out) } : {});
  } else if (command === "collect" && values.current) {
    const cfg = loadConfig(values);
    const domains = positionals.slice(1);
    const { errors } = await collectCurrent(cfg, domains.length ? { domains } : {});
    // A domain that couldn't read every repo keeps their last state, and says so by the exit code.
    if (errors.length) process.exitCode = 1;
  } else if (command === "collect") {
    const cfg = loadConfig(values);
    await collect(cfg);
    if (cfg.currentDomains.length) {
      // The daily snapshot is written by now; a failure here is logged, not fatal.
      try {
        await collectCurrent(cfg);
      } catch (e) {
        console.warn(`hq-stats collect: current domains not refreshed: ${e.message}`);
      }
    }
  } else if (command === "build") await aggregate(loadConfig(values), { live: !values.offline });
  else {
    console.error(`unknown command: ${command}\n\n${HELP}`);
    process.exit(1);
  }
} catch (e) {
  console.error(`hq-stats ${command}: ${e.message}`);
  process.exit(1);
}
