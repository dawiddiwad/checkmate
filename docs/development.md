# Develop Checkmate

Checkmate runs its CLI from a packed npm artifact. The required local gate checks generated contracts, types, lint, formatting, and public workflows.

## Prerequisites

- Node.js 24.12.0 or later.
- A real Pi CLI on `PATH` (`pi --version` must work). CI pins Pi 1.5.2. The tests use controlled hosts and a local Pi provider; they do not require provider credentials.
- Dependencies installed with `npm ci`.
- The Chromium of Playwright. Install it with `npx playwright install chromium-headless-shell`. Install it again after the Playwright version changes.

```sh
npm install -g @earendil-works/pi-coding-agent@1.5.2
npm ci
npx playwright install chromium-headless-shell
npm run phase:verify
```

To use a Chromium or Chrome that is installed on the computer, set `CHECKMATE_BROWSER_EXECUTABLE` to its full path. The tests, the catalogue check, and the documentation scripts then use that browser, and you do not install the Chromium of Playwright. CI sets the variable to the Chrome of the runner.

## Required checks

Run the full gate:

```sh
npm run phase:verify
```

It runs `npm run static:check` and `npm test -- --use-built-plugin`. `npm run static:check` runs the type and generated-file checks, lint, and Prettier in parallel. The packaged suite uses the bundle checked by the static checks.

`npm test` runs every case with [Playwright Test](https://playwright.dev/docs/intro). The setup in `test/e2e/packed-cli.ts` builds and packs the CLI one time and installs it into a disposable project. The cases use real SQLite, loopback applications, controlled hosts, Pi, and Chromium. `scripts/run-e2e.ts` has the expected count. It writes a JUnit report to `test-results/junit.xml`. The command fails when a prerequisite is missing, a case is absent, a case skips, or a case passes only on a retry.

The cases run in parallel worker processes, one worker for each processor. Each case gets its own workspace and processes. A worker can share a loopback server when the cases use only its address. Each case gets a copy of the prepared database. Browser cases share one Chromium instance per suite. Each case uses a separate browser context.

The 101-scenario map is [test/e2e/scenarios.json](../test/e2e/scenarios.json). Some historical Factory campaign behavior is outside this checkout. The local external Factory fixture does not verify Factory checkout, archive, budget, or campaign ownership. Tests use controlled hosts; they do not test live model judgment or require paid model calls.

Use `npm test` to run only the test suite after you install the same prerequisites. Use the real Pi CLI. The setup checks that `pi --version` succeeds and that the browser of `CHECKMATE_BROWSER_EXECUTABLE`, when set, is executable; it does not verify their identity.

Use `npx playwright test` to run a part of the suite. It does not check the count of cases.

```sh
npx playwright test -g 'Keep incomplete criteria unverified'
npx playwright test test/e2e/oracle-ui.test.ts --workers=1
npx playwright test --shard=1/2
```

Write a case with `test` from `test/context.ts`. Its `t` fixture gives `t.after` for cleanup and `t.diagnostic` for a note in the report.

CI runs the static checks and catalogue comparison alongside four shards of the packaged suite. Each shard uploads its JSON and JUnit reports as a `test-results-<shard>` artifact. The `verify` check requires all four reports and checks for the full count, distinct cases, and required scenarios. The release job runs `npm run static:check` on the release version. It runs `npm test` again only when `main` moved after the verified commit.

## Build and package

- `npm run build` regenerates contract types and regenerates the shipped skills from their templates and bundles the plugin.
- `npm pack ./cli` runs the CLI package build and creates the installable tarball.
- `npm run type:check`, `npm run lint:check`, and `npm run format:check` run the individual static checks.

The root package is private. The published CLI package is `cli/`. The build bundles `cli/src/main.ts` into the plugin. The pack step copies the plugin, README, and license into the CLI package. Keep `LICENSE` and package metadata with the code.

## Tool recipes

Checkmate ships its built-in recipes in `plugin/recipes/`. It loads project recipes from `.checkmate/recipes/` in the application workspace. Each tool has one JSON recipe. All built-in recipes include a `usage` array with Markdown usage notes. Project recipes can omit it. `node` gives `http`. `playwright-cli` gives `browser`. `maestro` gives `mobile`: it drives an app on an Android emulator or an iOS simulator. Setup records the tools that it finds as profile tools. The brief of a replicant names the recipe files that have usage notes for its tools. The host still runs the tools. The plugin build digest includes the built-in recipes.

The experimental [snapshot benchmark](../experiments/snapshot-ab/README.md) compares the browser recipe with v1.0.2. The worker can use a complete Playwright CLI diff for a positive observation on the same page. It must take a full snapshot for absence, an uncertain reference, or a break in the revision sequence. The wrapper forwards the reply. The worker applies these rules.

A recipe also gives the plan and run values of its tool. `observeFrom` maps each value that an assertion can observe from to `view` (what the tool shows now) or `state` (the stored state). `evidence` lists the evidence kinds that the tool makes. The optional `evidenceExtensions` maps a file extension to the default evidence kind of a file. A test of a plan can use only the `observeFrom` values of the recipes of the target tools. A run can record evidence kinds from those recipes and the built-in kind `observation`. A file uses the default kind for its extension from the target tools, or `observation` when those tools give no default.

A recipe also says what a target of its tool needs. `entryPoints` lists the entry points that an instance of such a target has: each has a `name`, a `kind` (`url`, `command`, or `value`), a `purpose` that the setup conversation shows, and an optional `pattern`, the regular expression that setup tests the value with. `node` and `playwright-cli` declare `web` with the pattern `^https?://`. `maestro` and `maestro-mcp` declare `app` and `device`. An entry point name means the same in every recipe. A recipe without `entryPoints` fits every target. `reachable` lists the checks that tell whether an instance answers, and all of them must pass. Core knows two kinds: `http` fetches the value of an entry (anything below HTTP 500 answers), and `command` runs a program and passes on exit code 0, and, with `contains`, when its output has each text (`{<entry name>}` stands for an entry value). A recipe with no `reachable` leaves the instance not checked. Quick setup records only the tools whose entry points are all among the given entries.

A recipe has the kind `cli` or `mcp`. A `cli` recipe describes a program that the replicant runs in its shell. An `mcp` recipe describes an MCP server that Checkmate starts for the replicant. `maestro-mcp` is the `mcp` recipe for `mobile`: it starts `maestro mcp --no-viewer`. An `mcp` recipe gives `server`, the command, arguments, and working directory of the server. Its `environment` goes to the server, not to the replicant. `maestro-mcp` sets `XDG_STATE_HOME` to the work folder, so the Maestro logs of the server stay out of the home folder (checked on Maestro 2.12.1). Recipes do not grant tool permissions. The target and its skills limit operations. The built-in Maestro target limits the server to its device and inline flows. Custom MCP servers publish their own tools. Claude Code uses its normal permission checks for them. Pi includes the selected server in the target’s tool set. Detection looks for the server command on `PATH`. It does not check that the command has an `mcp` subcommand. A server that does not start fails the replicant, and the replicant closes its tests as error.

Checkmate starts the server through `checkmate tool-server <recipe> <work folder> <session> <workspace> [<entry>=<value> ...]`, in `plugin/src/tool-servers.ts`. It starts the server in the work folder of the replicant, in a process group of its own. It lists only the tools of the recipe and refuses a call to any other tool, a refused argument, or another value of a pinned argument. When the host closes it, it stops the process group, so device drivers such as `xcodebuild` stop with the server. Claude Code workers and explorers get the server with `--mcp-config` and an `--allowedTools` rule for each recipe tool. They do not get `--strict-mcp-config`, because it also drops the MCP server of the plugin. Pi workers and explorers load the built-in MCP support (`--extension builtin:mcp`) and `plugin/pi/tool-servers.mjs`, which registers the server with `pi.registerMcpServer`. Pi then also connects the servers of the user's `mcp.json`, but `--tools` keeps only the listed MCP tools.

The tools of a replicant are the tools of the plan. A plan request can name them, for example `"tools": ["maestro"]`, and otherwise it has the tools of the target. When the tools of a replicant include two recipes of one capability, the replicant gets one of them. A replicant that Checkmate starts in a new process gets the `mcp` recipe. A replicant of the host session gets the other recipe, because Checkmate cannot attach a server there. The brief, the usage-text line, the delegated instruction, and the launch arguments use the same recipe. The built-in consumer gives the tools of the worker in `tools` of the `qa.execute` finish reply.

A recipe can also give `delegatedInstruction`, the text that an execute worker of the built-in QA consumer gets for the tool, and `closeSession`, the arguments that close the tool session after a `qa.execute` work. Each run has one tool session ID, `toolSession`, that every tool of the run uses.

The start event of an exploration stores the tool session name and data prefix of each replicant. The session name starts with the exploration marker, which includes the workspace nonce. The data prefix adds a final hyphen. The verifier uses the same marker with the suffix `-verify-`.

The contracts check the syntax of `observeFrom` and evidence kind names. When Checkmate saves a plan or records evidence, it checks the value against the recipes of the target tools. The workspace recipe catalog supplies these values to plan requests and prompts.

The Maestro CLI recipe tells replicants to set `XDG_STATE_HOME` per command to move Maestro 2.12.1's default test logs into the work folder. `--test-output-dir` and `--debug-output` direct flow artifacts and debug output from `test`. See [Maestro's log path](https://github.com/mobile-dev-inc/Maestro/blob/cli-2.12.1/maestro-cli/src/main/java/maestro/cli/report/TestDebugReporter.kt#L218-L225) and [test output options](https://docs.maestro.dev/maestro-flows/workspace-management/test-reports-and-artifacts).

## Testing a branch before release

A branch install needs no build step. Run `npm run build` and commit `plugin/dist/checkmate.js` before you push. `npm run type:check` fails when the bundle is stale.

Claude Code runs `dist/checkmate.js` from its installed plugin. Pi loads its extension and skill from `plugin/pi/` in both the git checkout and the npm package. Both Pi entry points use `plugin/dist/checkmate.js`. The npm pack step copies `plugin/` into the package because npm packages cannot include files from a parent directory. The npm `checkmate` executable points to that copy too.

Push the branch, then install it into a clean Claude Code or Pi setup:

```sh
claude plugin marketplace add dawiddiwad/checkmate@<branch>
claude plugin install checkmate@checkmate
pi install git:github.com/dawiddiwad/checkmate@<branch> -l
```

Check the build in each host:

```sh
node "<plugin root>/dist/checkmate.js" --version
node .pi/git/github.com/dawiddiwad/checkmate/plugin/dist/checkmate.js --version
```

The Claude Code plugin root is under `~/.claude/plugins/cache/checkmate/checkmate/`. Use a disposable host profile for these checks. Remove an old copy with `claude plugin uninstall checkmate@checkmate` or `pi remove <source> -l`.

Use the host commands to test the conversation. The agent runs the bundled CLI and replies with the outcome and any decision it needs. The standalone npm CLI gives command hints to its callers.

## Agent-only instructions

> **Agent only:** Read [AGENTS.md](../AGENTS.md) and [development procedures](../.agents/wiki/development-procedures.md) before changing code or tests. They link to the coding standards, architecture, and task-specific skills. Runtime instructions for stage workers and replicants live in the [test skill template](../scripts/templates/plugin/skills/test/SKILL.md) and [stage rules](../plugin/references/workflow.md). These files govern agent prompts; do not replace them with this guide.

## Review UI design

The review UI follows [The Sodium '84 design system](design-system.md). Read it before you change a stylesheet or a page of the UI.

The UI serves one stylesheet, `/assets/style.css`. `npm run build` writes it to `plugin/dist/style.css`: `plugin/src/ui/tokens.css`, then the other stylesheets of `plugin/src/ui/` in the order that `scripts/build-plugin.ts` gives. `plugin/src/ui/components/` has one stylesheet for each component. `base.css`, `layout.css`, `print.css`, `forced-colors.css`, and `pressed.css` have the rules that are not for one component. The order keeps the cascade. Before you move a file in the list, make sure that no rule changes which rule wins. Run `npm run build` after you change a stylesheet.

The markup of a component is in `plugin/src/ui/components/<name>.ts`, next to its stylesheet. It is one function with typed props, for example `statusMark({ state, label })`. A prop gives the meaning, for example the status, not a colour. Give other attributes as an object in `attrs`. A stylesheet uses colours only through the tokens of `plugin/src/ui/tokens.css`. `npm run lint:check` runs `scripts/check-styles.ts`. It fails on a raw colour in any other stylesheet, on a raw length in `gap`, `padding`, or `margin`, and on a viewport width that is not a [breakpoint](design-system.md#breakpoints). Each page is in `plugin/src/ui/screens/`. A screen composes components. Do not write the markup of a component in a screen.

The component catalogue shows each component in each state. Run `node scripts/ui-catalogue.ts` and open the URL that it prints. The script starts the UI with the `catalogue` start option of `startUi`. `checkmate ui` does not set this option, so the installed UI does not serve `/catalogue`. Each component has its examples in `plugin/src/ui/components/<name>.catalogue.ts`. An example calls the render function of the component with fixed props. `plugin/src/ui/screens/catalogue.ts` lists the catalogue files. When you add a component, add its catalogue file and list it in the screen. The catalogue test fails when a component has no entry.

CI compares the catalogue on the pull request branch with the pull request base commit. For a push to `main`, CI uses the previous tip from the push event. If the checkout is at `origin/main` and there is no push event, the check uses the first parent of the checkout.

The check is `scripts/check-catalogue.ts`. It builds the baseline in a temporary worktree. Then it runs `test/catalogue/catalogue.test.ts` with Playwright Test two times. The first run renders each component of the baseline in the `crt` and `contrast` themes, and writes the screenshots to a temporary folder. The second run compares the components of the checkout with these screenshots through `toHaveScreenshot`. The two themes run in parallel. No screenshot is stored in the repository. The check uses the same browser as the tests.

The comparison of a component passes when 1% of its pixels or less changed. It fails above 1%, and when the size of the component changed. A new or removed component is reported by name. It does not fail the check. A baseline build error or missing catalogue route fails the check.

Review the `catalogue-diff` artifact for changes. Its `report` folder is the Playwright report, with the expected image, the actual image, and the diff of each changed component. Its `results` folder has the same images as files. If you accept a deliberate visual change, add the `ui-change` label to the pull request. Verify reads the label when the comparison starts. A label change does not start a run. If you add the label after a failed run, select "Re-run failed jobs" or push a commit. On a push to `main`, verify reads the label from the pull request whose merge commit is the pushed commit. With the label, pixel differences are reported and the check passes. Without a matching pull request, the push check does not accept pixel differences. The label does not suppress build or render errors.

To inspect the results on your computer:

1. Run `git fetch origin main`.
2. Run `npm ci` and `npm run build`.
3. Run `node scripts/check-catalogue.ts --report-only`.
4. Run the `npx playwright show-report` command that the check prints.

## Documentation media

The diagrams of the README are SVG files in `docs/img/`: `loop.svg` (the double loop) and `control-loop.svg` (the core idea). Edit them as text. They copy the CRT theme of the review UI: the colours of `plugin/src/ui/tokens.css`, the bezel and the glass, the frame inset, the text glow, the scan lines, the vignette, and the flicker. Each file has a subset of VT323 inline, because GitHub and npm do not load a font file from an image. When you add a character that the subset does not have, get a new subset with the `text` parameter of the Google Fonts CSS API. Each file lights one path at a time with a CSS animation, and shows the caption of that path. `loop.svg` plays the explore route first: the route, each of the two loops once, then the promotion. The route stays lit, and the two loop captions stay for the whole loops phase. Then the plan route lights only the upper part, and the promotion part fades out. The loops do not turn again. With reduced motion, it holds one frame with a summary caption. Cyan marks only the oracle and the gap mark, as the UI uses cyan only for what needs a person. Do not add raster images to the repository. Put the screenshots of a pull request on a separate branch, for example `pr-assets/<topic>`.

Set `CHECKMATE_BROWSER_EXECUTABLE` and run `node scripts/ui-screenshots.ts <folder>` to capture each screen of the review UI at 1440×900. The script seeds `seedDemo` and `seedServices` of `scripts/ui-demo.ts` in a temporary workspace. `seedServices` adds work, leases, plan modes, Factory work, and chat turns. Each screen gets three files: `<screen>--crt.png`, `<screen>--contrast.png`, and `<screen>--plain.png` (the CRT theme with effects off). `index.json` in the folder gives the route and the design screen of each screen. The UI runs with a `claude` program that only lists models, so no agent starts. The running chat turn ends two minutes after the seed, so the script captures the chat screens first. The script exits with code 1 when a route answers with an HTTP error. To capture some screens only, add their names after the folder, for example `node scripts/ui-screenshots.ts <folder> plan-needs activity`. Then the script does not write `index.json`.
