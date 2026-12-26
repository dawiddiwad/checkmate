# Playwright CLI snapshot experiment

Use a separate checkout at Checkmate v1.0.2 with this patch. Keep the Git tag available. Run from the repository root on Linux or macOS with Node.js 24.12 or later. Set `CHECKMATE_BROWSER_EXECUTABLE` to an installed Chromium executable. Use a host that supports the CLI daemon.

```sh
npm ci
npm install --prefix .checkmate/tmp/ab-deps --no-save --ignore-scripts js-tiktoken@1.0.21
export NODE_PATH="$PWD/.checkmate/tmp/ab-deps/node_modules"
export CHECKMATE_BROWSER_EXECUTABLE=/usr/bin/chromium
node experiments/snapshot-ab/verify.mjs
node experiments/snapshot-ab/run.mjs 2 .checkmate/tmp/snapshot-ab.json
```

The tokenizer is a benchmark dependency only. The driver uses the local Playwright CLI from the lockfile. To test a different installation, set `AB_CLI_BIN` to its bin directory. The scripts call the built Checkmate wrapper through the PATH from `browserToolEnv`. Use a quiet host for time comparisons. Keep the JSON outside temporary folders if needed later. It contains complete tool replies from a synthetic loopback page. Do not run this recorder on private data.

## What the comparison covers

- A reads the recipe from the v1.0.2 tag. It takes an explicit full snapshot after each action.
- B reads the patched recipe. It uses added lines only when the diff has the correct base revision, URL, unique observation and next control. It takes a full snapshot for absence, pending work, missing data or an unusable diff.
- Both policies use the same Playwright CLI, fixture, Chromium, actions and expected results. Each run has its own output folder and session. The driver takes an initial full snapshot. It resolves the next control from the current observation. A missing control or a tool failure stops the benchmark.
- Each round runs the clean and faulty page with 4 and 80 orders. Pair order alternates by size, version and round. The default two rounds reverse the order for each pair. The eight checks cover a coupon, discount, shipping, tax, review, publication, delayed refresh and confirmation. Buttons are replaced after clicks. The refresh settles after 450 ms. Both policies wait 800 ms for that fixture.
- The four seeded defects are a wrong discount, wrong tax, a draft label that reappears after publication and a wrong delayed total. The expected values and fault map are separate from the page. A failed check is a detection. A false positive is a failed check on a correct result. A false negative is a passed check on a seeded fault. The driver also checks the observed values against the fault map.
- `verify.mjs` exercises two open sessions, a stale ref, an image, a trace and recovery after a disconnect. It modifies copies of a real reply to test fallback decisions. These probes are outside the timed runs.

## How to read the JSON

`summary` gives totals by policy. Each entry in `runs` contains the order, elapsed milliseconds, token counts, observations and tool calls. Each observation points to the zero-based call index for its evidence. For an absence claim, inspect the full reply. The raw diff preserves its line markers and both revisions.

Time includes open, the initial snapshot, all actions, explicit snapshots, the same wait and close. Tokenization runs outside the timer. `outputTokens` counts stdout and stderr separately for every successful command. `promptTokens` counts the filled delegated instruction and usage lines once per session. `tokens` adds both counts with o200k_base. A linked file costs no additional tokens unless its content is read.

The driver implements two fixed policies. It checks the recipe text and exercises real browser commands. It does not evaluate how a model interprets the instructions, discover unexpected faults or measure host billing, prompt caching or reasoning time. The parser is specific to this fixture. It is not part of the installed plugin. For a live follow-up, blind the worker to fixture labels, hold the host and model constant and score the recorded observations against the same fault map.
