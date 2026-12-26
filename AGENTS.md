<!-- hq:begin -->
<!-- Generated in rhizomatics/hq (lines/hq/agents.md) and copied in by sync-admin: change it there, never here. -->

This repo is a Rhizomatics product on the [HQ line](https://hq.rhizomatics.org.uk/lines/hq/), run from [Rhizomatics
HQ](https://hq.rhizomatics.org.uk/). HQ's policies are the rules here, and this file adds only what is particular to the
repo. Read the policies a task touches before starting it:

- [Development](https://hq.rhizomatics.org.uk/policies/development/): How a change to a product is made and checked:
  recorded decisions first, tests, a running instance, the standard commands.
- [Design](https://hq.rhizomatics.org.uk/policies/design/): RFCs, design principles and roadmaps in each product repo's
  `docs/`, where decisions are written down, and pull requests checked against them.
- [Agent instructions](https://hq.rhizomatics.org.uk/policies/agent_instructions/): One AGENTS.md at each repo's root:
  HQ's block, then only what is particular to the repo. No CLAUDE.md, symlinks or copied agents.
- [Scripts over agents](https://hq.rhizomatics.org.uk/policies/scripts_over_agents/): Work that needs no judgement is
  done by a script, not an agent.
- [Skills](https://hq.rhizomatics.org.uk/policies/skills/): Policies and processes say what is done and why; skills only
  add what an agent needs to carry them out.
- See also the [HQ strategy](https://hq.rhizomatics.org.uk/strategies/hq/) for where the line is heading, and [every
  policy](https://hq.rhizomatics.org.uk/policies/).

Standard commands ([Development](https://hq.rhizomatics.org.uk/policies/development/#standard-commands)); below, this
file lists any that differ:

- Install, as CI does: `npm ci`
- Run the tests: `npm test`
- Tests with the coverage floor: `npm run test:coverage`, or `npm run coverage` in the TypeScript plugins
- Build (TypeScript plugins only): `npm run build`
- Lint: `npm run lint`
- Format, or check it: `npm run fmt`, `npm run fmt:check`
- Every pre-commit hook on staged files: `prek run`
- Refresh dependencies and tools: `mise run refresh`

<!-- hq:end -->
