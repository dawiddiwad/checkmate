# Use Checkmate from a factory

Use the npm CLI when a factory controls ticket intake, builds, and QA stages.

| Role           | Owns                                                                              |
| -------------- | --------------------------------------------------------------------------------- |
| Oracle         | Answers, plan approvals, result decisions, and promotion.                         |
| Planner and QA | Draft tests, run them, and record observations and evidence.                      |
| Factory        | Checks out code, builds it, starts and resets the application, and fixes defects. |
| Host           | Models, credentials, tools, and permissions.                                      |
| Checkmate      | The shared SQLite record and workflow gates.                                      |

When asked, Checkmate starts workers through the configured host. It does not check out code or start the application. Host permissions remain in the host. Checkmate gates use the records; they are not an operating-system sandbox.

## Before you start

- Use Node.js 24.12.0 or later and install the CLI with `npm install -g @xoxoai/checkmate`.
- Run commands in the workspace that contains `.checkmate/checkmate.db`, or pass `--workspace <path>`.
- Configure Claude Code or Pi on `PATH` for the built-in QA consumer.
- Install Playwright CLI when a test uses a browser. Playwright CLI uses an installed Chrome, or a browser that `playwright-cli install-browser` installs. To use another browser, name its executable in `.playwright/cli.config.json` under `browser.launchOptions.executablePath`; `checkmate setup` checks that it runs.
- Save the tester rules on the Settings page of the review UI, or give `--allow` to a `qa` command. The built-in QA consumer gives these tools to the stage workers. The host enforces those permissions.

For Claude Code, the default tool rules are the tester rules of the workspace. `--allow` replaces them for one request. For Pi, set `CHECKMATE_HARNESS=pi` and omit `--allow` and `--claude-arg` from `qa` commands. Pi reads standard input until it ends, so run `pi -p` with `< /dev/null`. Each test of a `qa execute` work runs in its own Pi process with the Checkmate build of its parent. Give a project package approval with `pi --approve` or remove a stale global copy. See [Start Checkmate](start.md#use-a-host-plugin).

Read [CLI and record reference](reference.md) for global options and exact command forms. Check `checkmate --help` for the installed version.

## Prepare a target profile

Create and save a profile once for the intended capabilities. This example needs no running instance. Change its operations and approval policy for your application.

```sh
checkmate target open shop --entry-point "web:url:Shop API." \
  --capabilities http --operations read_catalog
checkmate target save shop <<'JSON'
{
  "contractVersion":"toolkit-2", "targetId":"shop", "revision":1,
  "entryPoints":[{"name":"web","kind":"url","purpose":"Shop API."}],
  "capabilities":["http"], "tools":[],
  "authentication":{"kind":"none","references":[]},
  "allowedOperations":["read_catalog"],
  "startup":{"owner":"factory","command":null}, "cleanup":"No test data.",
  "readyForLiveExecution":true, "approvals":{"plan":"required","result":"required"}
}
JSON
```

## Mode 1: build first, retest, and promote

Use this mode when the oracle can approve the ticket rules before the first build.

1. [Prepare a target profile](#prepare-a-target-profile) when no matching target exists.

2. Save the ticket source in the workspace as `ticket.md`.
3. Open a plan:

   ```sh
   checkmate plan open SHOP-12 --target shop@1 \
     --objective "Check the promotion quote." --source ticket.md
   ```

4. Write the rules and tests. The QA planner needs a running build and an instance. Before the first build, save the plan yourself with `checkmate plan save SHOP-12`. When a build runs on an instance (steps 9 and 10), ask the planner:

   ```sh
   checkmate qa plan SHOP-12 --build shop-build-1 --instance local --wait 3600
   ```

5. Read the plan and its open gaps with `checkmate status SHOP-12`.
6. Answer each gap that blocks a test.
7. Ask the planner to apply answers in a new revision with `checkmate qa revise SHOP-12 --wait 3600`. An answer alone does not start a revise. Update the current revision number.
8. Approve the latest revision when the target requires approval. Replace `SHOP-12@1` with the revision you reviewed:

   ```sh
   checkmate plan approve SHOP-12@1 --rationale "The ticket rules are correct."
   ```

9. Build the application and start it. Record a unique build ID.
10. Add the running application as an active instance. Replace the example URL with its actual URL:

    ```sh
    checkmate target instance add shop local --entry "web=http://127.0.0.1:4173"
    ```

11. Set the plan ID and latest revision:

    ```sh
    PLAN=SHOP-12
    REV=1
    ```

Replace `shop-build-1` and `shop-build-2` in the commands below with the IDs that the factory assigns to each build.

12. Explore the first build. The host owns tool permissions. Use `--allow` with Pi tool names to keep the factory exploration's tool list explicit. Without `--allow`, a Pi exploration uses the tools and MCP servers of the host for context:

    ```sh
    checkmate explore start "$PLAN" --build shop-build-1 --instance local --allow Read --allow Bash
    checkmate explore wait <explorationId>
    ```

    Replace `<explorationId>` with the ID in the start receipt. Resolve open questions before promotion.

13. Start the first run on the first build. Select ready tests when the plan has open gaps:

    ```sh
    checkmate run begin run-1 "$PLAN@$REV" --build shop-build-1 \
      --instance local --partial ready_only
    checkmate qa execute run-1 --wait 3600
    ```

14. Read the first run and its evidence.
15. If the first run found a gap, answer it.
16. If you answered a gap, ask the planner to apply it in a new revision with `checkmate qa revise "$PLAN" --wait 3600`. Update `REV`.
17. Approve the latest revision when the target requires approval.
18. Accept the result when it records what QA observed. This applies even when it records a failure. Acceptance does not mean that the build passed.
19. Give each real defect and its evidence to the factory.
20. Build and start a distinct fixed build. Record its build ID.
21. Retest the open defects and ready regression tests:

    ```sh
    checkmate explore start "$PLAN" --build shop-build-2 --instance local --allow Read --allow Bash
    checkmate explore wait <explorationId>
    checkmate run begin run-2 "$PLAN@$REV" --build shop-build-2 \
      --instance local --partial ready_only --retest-of run-1
    checkmate qa execute run-2 --wait 3600
    checkmate run show run-2
    ```

22. Read the retest result and evidence. Retest any open exploration claims.
    If any test still fails, give the new evidence to the factory. Build another distinct build and repeat the retest with a new run ID. Do not promote a failing run.
23. When every test passes with evidence, accept the result:

    ```sh
    checkmate result accept run-2 --rationale "The fixed build passes the ticket rules."
    ```

24. Promote the passing tests:

    ```sh
    checkmate plan promote "$PLAN@$REV" --run run-2 --build shop-build-2 \
      --rationale "Save these tests for this ticket."
    checkmate plan promotions SHOP-12
    ```

Promotion is an explicit oracle decision. It requires the latest plan revision, the latest recorded build, a completed run on that revision and build, explicit result acceptance, evidence for every assertion, and a passing result for every test. Each rule must have a test. Resolve open gaps, questions, and claims first. One run must cover every test. Do not record another run or exploration before promotion. The promotion creates an immutable snapshot with its tests and provenance.

To retest, use a new run ID and a distinct build. A run does not change the earlier run.

## Mode 2: run only promoted tests

Use permanent mode for recurring QA. The factory builds and starts the application, then gives the run an explicit build ID.

1. List the promotions and choose the exact latest snapshot:

   ```sh
   checkmate plan promotions SHOP-12
   ```

2. Set the promotion ID from that output. This example uses `SHOP-12@5`:

   ```sh
   PROMOTION=SHOP-12@5
   CURRENT_BUILD=shop-build-3
   ```

3. Start the permanent run on the current build:

   ```sh
   checkmate run permanent run-3 SHOP-12 --build "$CURRENT_BUILD" \
     --instance local --promotion "$PROMOTION"
   ```

4. Request its execution:

   ```sh
   checkmate qa execute run-3 --wait 3600
   ```

5. Read the run and its selected promotion:

   ```sh
   checkmate run show run-3 --json
   ```

The CLI requires `--build`. A build is any text on one line, up to 200 characters. Checkmate removes the spaces around it. `--promotion` is optional; use it to require one exact latest snapshot. Checkmate selects only the immutable tests in the promotion. A later draft cannot change that selection. Permanent mode starts no exploration and creates no discovery gaps or potential-issue findings.

Checkmate refuses a missing, wrong-ticket, stale, empty, rejected, or withdrawn promotion before it starts the run or host. It does not fall back to an older snapshot. A rejected promoted revision or withdrawn source-result acceptance blocks new permanent runs. If the promotion is withdrawn before the execute request or resume, Checkmate refuses those actions too. Check `checkmate plan promotions SHOP-12` and fix the current plan or result before you promote again.

A permanent run can record failed assertions and evidence. Use a normal run to check new behavior. Follow [Mode 1](#mode-1-build-first-retest-and-promote) to create a new promotion after a fix.

## Read status and recover

Run these commands when the next owner is unclear:

```sh
checkmate status SHOP-12
checkmate inbox
checkmate run show <runId>
```

Follow the `next` lines from status. A `qa` command with `--wait` prints `running` while the work is open. Run `checkmate work wait <workId>` again. When a `qa.execute` work fails, is cancelled, or expires, the run stays started. Read the open tests before you resume:

```sh
checkmate run resume <runId>
checkmate qa execute <runId> --wait 3600
```

Resume checks the instance, target profile, and run gate. It records a new attempt and lists the open tests. It does not run test actions. When an action may have changed application data and cannot be checked safely, close that test as `error` with a reason. See [Local human-oracle QA](local-qa.md#review-a-result-and-retry) for the recovery steps.

## One-shot QA with a stored run

Use `checkmate test` in a pipeline for QA on one build. It plans, explores, and stores the defects as a run. The run needs no harvest step.

```sh
checkmate test shop-12 --url http://127.0.0.1:4101 --source ticket.md \
  --build shop-build-2 --data environment --policy "The shop keeps no data." --allow Read --allow Bash
checkmate explore wait x-1 --timeout 540
checkmate export run findings-x-1 --format junit --out junit.xml
```

Replace `x-1` with the exploration ID in the `test` reply. Repeat `explore wait` while it prints `interrupted`. An exploration that can change data needs a data kind. Give `--reset "<command>"` with a command that restores the seed data, or `--data environment|isolation --policy "<text>"` when the environment or the testers' isolation keeps the data safe. Checkmate refuses the exploration without one. Checkmate runs the recorded command when the exploration gets its lease, before its testers start. It does not run it again for `explore follow`: the first reset applies to the follow-ups.

The run ID is `findings-<explorationId>`. Each defect is one failed test. The other tests of the plan are not selected. The JUnit file marks each unselected test as `skipped` with its reason, for example the open gap that blocks it.

Before a pipeline starts the next step, check the owner:

```sh
checkmate status shop-12 --fail-on-blocked
```

Exit code 3 means an open blocking gap, or a wait on the oracle (see the table in the exit codes section). Read the questions with `checkmate status shop-12` and stop.

## Exit codes for a pipeline

Use this one table in CI. Each command has its own row set. Read the exit code and the `reason:` lines, or the JSON fields named here.

| Command                                                          | 0                                                              | 1                                                                                                                                                                                                                      | 2                                                                                                                                                                                   | 3                                                                      |
| ---------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `checkmate run show <runId> --gate`                              | `passed`: every selected test passed, and coverage is complete | `defects`: a test failed                                                                                                                                                                                               | `could_not_test`, `partial_coverage`, or `unverified_checks`: a test could not run, the run did not finish, a test was not selected, or a deterministic check has no expected value | `blocked_on_oracle`: an open blocking gap waits for an oracle decision |
| `checkmate status <planId> --fail-on-blocked`                    | No open blocking gap, and the plan does not wait on the oracle | The command was rejected                                                                                                                                                                                               | (not used)                                                                                                                                                                          | An open blocking gap, or the plan waits on the oracle                  |
| `checkmate status <planId>` (no flag)                            | Always, for a readable plan                                    | The command was rejected                                                                                                                                                                                               | (not used)                                                                                                                                                                          | (not used)                                                             |
| `checkmate run gate <planId@rev> --build <build>`                | The run can begin                                              | Refused: no test is ready, a data policy is missing, the target is not ready, the plan is not approved, or an assertion has a compound check. With `--partial wait_for_resolution`, an open blocking gap also refuses. | (not used)                                                                                                                                                                          | (not used)                                                             |
| `checkmate work wait <workId>`, and a `qa` command with `--wait` | `completed`, or `running` when the time limit passed           | `interrupted` or `operational_error`: the work failed, was cancelled, or expired, or its runner stopped before it claimed. The hint then gives `checkmate work run <workId>`                                           | (not used)                                                                                                                                                                          | (not used)                                                             |
| Any other command                                                | Completed or `needs_decision`                                  | Rejected or an operational error                                                                                                                                                                                       | (not used)                                                                                                                                                                          | (not used)                                                             |

A failed test outranks the other codes in `run show --gate`. Partial coverage never exits 0. A run with a deterministic check that the code did not verify never exits 0. The gate names the checks and the revise command. The gate also reports how many verdicts the agent judged (`judgedByAgent`), because those pass without a value comparison.

Code 3 always means the same thing: an open blocking gap waits for a decision. A plan with an open blocking gap exits 3 with `--fail-on-blocked`, even when its ready tests can run. Read `waitsOn` in the status to see whether the oracle or QA acts next.

Sample GitHub Actions step for a run:

```yaml
- name: Gate on the Checkmate run
  run: |
    checkmate export run "$RUN_ID" --format junit --out reports/junit.xml
    checkmate run show "$RUN_ID" --gate
```

The step fails for every code except 0. The JUnit file tells a reader which tests failed and which could not run.

## Assertions with an observed item and an expected value

A deterministic assertion names what is observed and the expected value separately:

```json
{
	"id": "A1",
	"check": "The kettle price shown on the product page is 240 PLN.",
	"checkKind": "deterministic",
	"observe": "the kettle price on /",
	"expected": "240 PLN"
}
```

The child records only the observed value with `run check --observed "300 PLN"`. The code compares it with `expected` and records `passed` or `failed`. `--result` is refused for these assertions. A value that cannot be observed is recorded as `not_checked` with `--reason`.

A deterministic check without an `expected` value is not verified by code. Plan save refuses it, `run begin` refuses a plan that holds one, and `checkmate qa revise <planId>` migrates it to the current shape without an oracle decision. A check that cannot be split without a decision raises a blocking gap instead. Use `agent_observation` for a judgment that has no value to compare.

Older plans with check text only still run, but the gate reports them as checks the code cannot compare. Revise the plan to give each comparable value an `observe` and an `expected`.

## Data kinds, prepare, and cleanup

A target records how its data stays safe. Setup asks for one of these kinds:

| Kind                     | Setup                                  | What Checkmate does                                                                                                                              |
| ------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reset command            | `--reset "<command>"`                  | Runs the command before each run, and at the lease grant of each exploration. Each instance runs one test at a time.                             |
| Reset by the environment | `--data environment --policy "<text>"` | Runs nothing. The pipeline gives each run fresh data.                                                                                            |
| Isolation                | `--data isolation --policy "<text>"`   | Runs nothing. Testers create their own records and use the users the policy names.                                                               |
| Reset by Factory         | `--data factory [--policy "<text>"]`   | Runs nothing. Each instance runs one test at a time. This version refuses the lease of an exploration, because it has no `factory.prepare` work. |

`--reset` and `--cleanup` do not go with `--data factory`.

The policy is text, or `--policy-file <path>` for a file that you own. Checkmate reads the file each time it needs the policy. The policy is a binding rule for every tester, explorer, and execute child. The planner sees it too.

Two optional hooks run with any kind:

- `--reset "<command>"` is the prepare hook. It runs before each run begins. An exploration runs it when it gets its lease, before its testers start. A test in a Claude Code session (`--session`) runs it at its start. It does not run before `explore follow`. See [Leases](reference.md#leases).
- `--cleanup "<command>"` runs when the run or exploration ends. For an exploration, the cleanup is owed from the lease grant, and runs after the processes of its work are gone. It runs also after an interrupted run when the run is finished or resumed and finished. A cleanup that fails is listed in the finish reply as `cleanupFailures`. It does not change a test verdict.

Setup also takes `--hook-timeout <seconds>` (default 120). A prepare that fails or times out stops the run before any test, and the command output shows the reason. For an exploration, it refuses the lease with the reason, and the exploration is `failed`.

A reset command runs before each test that does not continue an earlier test of the same run, so one test's records do not change another test's counts. A test that depends on an earlier test in the run runs after it with no reset between. Setup takes `--reset-per-test off` for a reset that is too slow to run before each test. Then the reset runs only once, before the run.

Every hook gets `CHECKMATE_MARKER` in its environment. The marker is `qa-<workspaceNonce>-<runId>` for a run and `qa-<workspaceNonce>-<explorationId>` for an exploration. Use the value from the environment to name records in prepare and find them in cleanup. New exploration data prefixes start with that marker, for example `qa-abc123-x-1-a1-` for the first tester and `qa-abc123-x-1-verify-` for the verifier. An exploration that started before Checkmate stored these prefixes keeps its original prefixes.

Standard output of prepare, up to 8 KB, becomes facts for the run. The children receive it in their prompts, and `run show --json` shows it in `request.facts`. Write only facts that are safe to show: test user names and record IDs. Never write a secret, a password, or a token. Reports show the kind and the policy. They do not show the hooks.

A hook is a shell command. It can call a script, or start a headless agent that uses your own skill. Checkmate does not drive a skill itself.

Example for a Salesforce-style sandbox that cannot be reset: the policy says to create records with the marker in their names, to use the listed test users, and never to change a record that the run did not create. The prepare hook creates the test users and prints their IDs as facts. The cleanup hook deletes every record whose name contains the marker.

```sh
checkmate setup --url https://sandbox.example.test --target crm --data isolation \
  --policy-file ./qa-policy.md --reset "node scripts/prepare-sandbox.mjs" \
  --cleanup "node scripts/cleanup-sandbox.mjs"
```

A driver never writes a command, a policy, or a hook to get past a refusal. Ask the person for them.
