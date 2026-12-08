# Use Checkmate from a factory

Use the npm CLI when a factory controls ticket intake, builds, and QA stages.

| Role      | Owns                                                                              |
| --------- | --------------------------------------------------------------------------------- |
| Oracle    | The mode of a plan, answers, plan approvals, result decisions, and promotion.     |
| QA        | Rules, tests, observations, and evidence.                                         |
| Factory   | Checks out code, builds it, starts and resets the application, and fixes defects. |
| Host      | Models, credentials, tools, and permissions.                                      |
| Checkmate | The shared SQLite record and workflow gates.                                      |

When asked, Checkmate starts workers through the configured host. It does not check out code or start the application. Host permissions remain in the host. Checkmate gates use the records; they are not an operating-system sandbox.

Factory is a routed service. A person or an external system does its work. Checkmate has no built-in Factory agent. See [Factory work](#factory-work).

## Before you start

- Use Node.js 24.12.0 or later and install the CLI with `npm install -g @xoxoai/checkmate`.
- Run commands in the workspace that contains `.checkmate/checkmate.db`, or pass `--workspace <path>`.
- Configure Claude Code or Pi on `PATH` for the built-in QA consumer.
- Install Playwright CLI when a test uses a browser. Playwright CLI uses an installed Chrome, or a browser that `playwright-cli install-browser` installs. To use another browser, name its executable in `.playwright/cli.config.json` under `browser.launchOptions.executablePath`; `checkmate setup` checks that it runs.
- Set **Default tools for new tests** in **Settings › Coding harness**, or give `--allow` to a `qa` command. The built-in QA consumer gives these tools to the stage workers. The host enforces those permissions.

For Claude Code, the default tool rules are the replicant rules of the workspace. `--allow` replaces them for one request. For Pi, set `CHECKMATE_HARNESS=pi` and omit `--allow` and `--claude-arg` from `qa` commands. Pi reads standard input until it ends, so run `pi -p` with `< /dev/null`. Each test of a `qa execute` work runs in its own Pi process with the Checkmate build of its parent. Give a project package approval with `pi --approve` or remove a stale global copy. See [Start Checkmate](start.md#use-a-host-plugin).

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

`startup.waitForBuild` is optional. The default is `false`. Set `"waitForBuild":true` in `startup` to make an exploratory plan wait for the build that its request names. A plan in plan mode always waits for its first build. See [The first-build wait](#the-first-build-wait).

## Choose the mode of a plan

A plan has a mode. The mode says how the plan gets its rules and its permanent tests.

|                                  | `exploratory` (default)                                                                                                                                  | `plan`                                                                                                                                        |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| When work starts                 | At once, on the active instance. The plan waits for its build only when the request names a build and the profile has `startup.waitForBuild: true`.      | When an active instance serves the build of the request. With no build in the request, when the target has an active instance.                |
| How the rules and the tests come | Each exploration sets the rules from the sources and from what it found. After each exploration, Checkmate adds a test for each rule that got a verdict. | The QA worker of `qa.plan` writes the rules, the tests, and the gaps from the sources and the running build. `qa.revise` applies the answers. |
| How promotion is gated           | The clean-rules gate. `plan promote` names no run.                                                                                                       | The run gate. `plan promote` names an accepted, passing run with `--run`.                                                                     |

The oracle chooses the mode. Set it in the **Mode** field of the **New change** form of the review UI, or when you open the plan:

```sh
checkmate plan open checkout --target shop@1 --objective "Check the promotion quote." \
  --source ticket.md --mode plan --build shop-build-1
```

`--mode` takes `exploratory` or `plan`. `--build` names the build that the plan waits for. `checkmate test` always opens a plan in exploratory mode. `checkmate plan request checkout` shows the mode, the build, and each change of the mode.

To change the mode, the oracle runs:

```sh
checkmate plan mode checkout plan --rationale "Write the tests from the ticket after the build."
```

Each change writes one decision row. A command that names the current mode records nothing and replies `recorded: false`. `plan mode` is guarded, as `plan promote` is. The operator or the chat assistant can run it. Checkmate also refuses it while the plan has open QA work or a running exploration. Wait for the work, or stop it with `checkmate work cancel <workId> --reason "<why>"`.

### The first-build wait

A plan in plan mode waits for its first build. An exploratory plan waits only when its request names a build and the profile has `startup.waitForBuild: true`. The wait applies while the plan has no revision and no exploration. Then its status is `needs_build`, and it waits on the factory. No `qa.plan` work and no exploration starts, and `explore open` is refused. Checkmate does not request the build by itself. The `next` lines of the status give two ways to get the build:

1. Request it from Factory. Factory delivers the build and the instance, and Checkmate records them. See [The first build](#the-first-build):

   ```sh
   checkmate factory build checkout
   ```

2. Build and start the application yourself, then record the instance by hand:

   ```sh
   checkmate target instance add shop local --entry "web=http://127.0.0.1:4173" --build shop-build-1
   ```

The wait ends when an active instance serves the build of the request. With no build in the request, it ends when the target has an active instance.

## Exploratory mode

Use this mode to test a change with a swarm of replicants. Promote the tests after the explorations confirm the rules.

1. [Prepare a target profile](#prepare-a-target-profile) when no matching target exists.
2. Save the ticket source in the workspace as `ticket.md`.
3. Build the application and start it. Record a unique build ID.
4. Add the running application as an active instance. Replace the example URL with its actual URL:

   ```sh
   checkmate target instance add shop local --entry "web=http://127.0.0.1:4173" --build shop-build-1
   ```

5. Open a plan. The default mode is `exploratory`:

   ```sh
   checkmate plan open checkout --target shop@1 \
     --objective "Check the promotion quote." --source ticket.md
   ```

   You can skip this step. `checkmate test` opens the plan when you give it `--target`, `--objective`, and `--source`.

6. Explore the build. The host owns tool permissions. This example uses Claude Code tool names. For an explicit Pi tool list, use Pi names such as `read` and `bash`. Omit `--allow` to use the Pi integrations available to the workspace.

   ```sh
   checkmate test checkout --build shop-build-1 --instance local --allow Read --allow Bash
   checkmate explore wait <explorationId>
   ```

   Replace `<explorationId>` with the ID in the `test` reply.

7. After each exploration, Checkmate edits the plan. The first exploration saves revision 1: the rules become requirements, each rule with a verdict gets a test, and each rule with no verdict gets an open gap. A question stays a question of the exploration. A later exploration or a follow-up adds a test for each rule that got a verdict. It removes the gap that Checkmate wrote for that rule. A gap that a person wrote stays open.
8. Read the status:

   ```sh
   checkmate status checkout
   ```

   When more exploration is the next action, the state is `ready_to_test` and the plan waits on QA. Each `not clean` line gives one reason, for example `Rule R2 has no verdict on build shop-build-1.` The JSON output gives the reasons in `clean.reasons`. An open question that does not block testing is one of these reasons. The state stays `ready_to_test`.

9. Answer each open question and gap with `checkmate gap answer`. For a question of an exploration, test the answer on the latest build: run `checkmate explore follow <explorationId>` for an exploration on that build, or explore that build again. For a gap of the plan, apply the answer in a new revision with `checkmate qa revise checkout --wait 3600`.
10. Triage each claim that waits on the oracle with `checkmate claim accept` or `checkmate claim reject`. Request a fix of the real defects. See [The fix loop](#the-fix-loop):

    ```sh
    checkmate factory fix checkout
    ```

11. When Factory finishes the fix work, Checkmate records the fixed build and its instance. The status is `needs_retest`, and its `next` line names the build and the instance. If the factory works outside Checkmate, record the fixed build on the instance yourself:

    ```sh
    checkmate target instance replace shop local --entry "web=http://127.0.0.1:4173" --build shop-build-2
    ```

12. Explore again. `checkmate test` explores again while the plan is not promoted:

    ```sh
    checkmate test checkout --build shop-build-2 --instance local --allow Read --allow Bash
    checkmate explore wait <explorationId>
    ```

    A person requests each exploration. Checkmate does not start the next exploration automatically.

13. When the target requires approval, a new revision has the state `needs_approval`. Approve the latest revision. Replace `checkout@3` with the revision that status names:

    ```sh
    checkmate plan approve checkout@3 --rationale "The rules match the ticket."
    ```

14. Repeat steps 8 to 13 until the state is `ready_to_promote`. The plan then waits on the oracle.
15. Promote the tests. Use the latest build of the plan. Do not name a run:

    ```sh
    checkmate plan promote checkout@3 --build shop-build-2 \
      --rationale "The rules are clean on the fixed build."
    checkmate plan promotions checkout
    ```

The rules are clean on a build when all of these are true:

- An exploration ran on the build, and the latest exploration on the build is `completed`.
- No claim of the plan is open, and no question of the plan is open, also from an exploration that did not complete.
- An exploration or a follow-up on the build tested each answer of the plan.
- No run of the plan has an open defect, also a findings run, and no run of the plan is started.
- The plan has a revision and rules. The revision is approved when the target requires approval. No gap of the plan is open, no gap of a run waits for adoption, and no decision waits for a revision.
- Each rule has a test, and each test is ready and has an assertion.
- Each rule has a right verdict on the build for its current text, no wrong verdict, and each right verdict has the text of what the replicant saw. A verdict on an earlier text of the rule does not count.

The promotion also needs the latest revision and the latest build of the plan. A promotion row of an exploratory plan names the exploration and a digest of the rules, not a run. `plan promotions` shows `basis=exploration`.

## Plan mode

Use this mode when QA must write the tests from the ticket after the first build. Run the tests from the plan once they are ready. To reuse a fixed snapshot with `run permanent`, first promote an accepted passing run.

1. [Prepare a target profile](#prepare-a-target-profile) when no matching target exists.
2. Save the ticket source in the workspace as `ticket.md`.
3. Open the plan in plan mode. Name the build that the plan waits for:

   ```sh
   checkmate plan open checkout --target shop@1 --objective "Check the promotion quote." \
     --source ticket.md --mode plan --build shop-build-1
   ```

4. Read the status. Until an active instance serves the build, the state is `needs_build`, and the plan waits on the factory.
5. Request the build from Factory with `checkmate factory build checkout`. Factory delivers the build and its instance. See [The first build](#the-first-build). Or build the application and start it yourself. Then add the running application as an active instance with its build. Replace the example URL with its actual URL:

   ```sh
   checkmate target instance add shop local --entry "web=http://127.0.0.1:4173" --build shop-build-1
   ```

   The state is now `needs_plan`, and the plan waits on QA.

6. Request the plan. `--build` defaults to the build of the plan request. With one active instance, `--instance` is optional:

   ```sh
   checkmate qa plan checkout --wait 3600
   ```

7. Read the plan and its open gaps with `checkmate status checkout`.
8. Answer each gap that blocks a test.
9. Apply the answers in a new revision with `checkmate qa revise checkout --wait 3600`. If the `reviseAfterAnswer` link is enabled, use the work that Checkmate already requested.
10. Set the plan ID and the latest revision. Replace `2` with the revision that status names:

    ```sh
    PLAN=checkout
    REV=2
    ```

11. Approve the latest revision when the target requires approval:

    ```sh
    checkmate plan approve "$PLAN@$REV" --rationale "The ticket rules are correct."
    ```

12. Start the first run on the first build. Select ready tests when the plan has open gaps:

    ```sh
    checkmate run begin run-1 "$PLAN@$REV" --build shop-build-1 \
      --instance local --partial ready_only
    checkmate qa execute run-1 --wait 3600
    ```

13. Read the first run and its evidence.
14. If the first run found a gap, answer it. Then run `checkmate qa revise "$PLAN" --wait 3600`, update `REV`, and approve the new revision when the target requires approval.
15. Accept the result when it records what QA observed. This applies even when it records a failure. Acceptance does not mean that the build passed.
16. Request a fix of the open defects with `checkmate factory fix "$PLAN"`. See [The fix loop](#the-fix-loop).
17. When Factory finishes the fix work, Checkmate records the fixed build and its instance. The status is `needs_retest`, and its `next` line names them. If the factory works outside Checkmate, build and start a distinct fixed build, and record it on the instance yourself:

    ```sh
    checkmate target instance replace shop local --entry "web=http://127.0.0.1:4173" --build shop-build-2
    ```

18. Retest the open defects and the ready tests:

    ```sh
    checkmate run begin run-2 "$PLAN@$REV" --build shop-build-2 \
      --instance local --partial ready_only --retest-of run-1
    checkmate qa execute run-2 --wait 3600
    checkmate run show run-2
    ```

19. Read the retest result and evidence. If any test still fails, request a fix again. Get another distinct build and repeat the retest with a new run ID. Do not promote a failing run.
20. When every test passes with evidence, accept the result:

    ```sh
    checkmate result accept run-2 --rationale "The fixed build passes the ticket rules."
    ```

21. To create a permanent snapshot, promote the passing tests:

    ```sh
    checkmate plan promote "$PLAN@$REV" --run run-2 --build shop-build-2 \
      --rationale "Save these tests for this ticket."
    checkmate plan promotions checkout
    ```

A plan in plan mode with no revision takes only `qa plan`. Checkmate refuses an exploration of it: `Plan <planId> is in plan mode and has no plan yet. QA writes it first.` After the first revision, explorations are allowed. To explore a build, run `checkmate explore start "$PLAN" --build <build> --instance local --allow Read --allow Bash`. Resolve the open questions and claims of an exploration before promotion.

The run gate requires the latest plan revision, the latest recorded build, a completed run on that revision and build, explicit result acceptance, evidence for every assertion, and a passing result for every test. Each rule must have a test. Resolve open gaps, questions, and claims first. One run must cover every test. Do not record another run or exploration before promotion. `plan promotions` shows `basis=run`.

To retest, use a new run ID and a distinct build. A run does not change the earlier run.

## Factory work

Factory gets four work types. See [Factory work](reference.md#factory-work) for the input, the reply, and the check of each type.

| Type              | What Factory does                                                          |
| ----------------- | -------------------------------------------------------------------------- |
| `factory.build`   | Builds the build of a plan, starts it, and replies with the instance.      |
| `factory.fix`     | Fixes open defects, starts the fixed build, and replies with the instance. |
| `factory.prepare` | Prepares the test data at the lease grant of an exploration.               |
| `factory.cleanup` | Cleans that data after the release of the lease.                           |

The route of the `factory` service decides who does the work. The default is a person: the work shows in Activity of the review UI, and a person takes it there. To give the work to an external system, route `factory`, or one Factory type, to an external consumer. Checkmate refuses a built-in route for Factory, because it has no built-in Factory agent:

```sh
checkmate services show --json
checkmate services save <<'JSON'
{ "qa": { "consumer": "builtin" }, "factory": { "consumer": "external", "name": "ci" },
  "oracle": { "consumer": "human" }, "types": {},
  "next": { "reviseAfterAnswer": false, "fixAfterAcceptedClaim": false, "retestAfterBuild": false,
            "planAfterBuild": false, "exploreAgain": { "on": false, "maxExplorations": 3 } } }
JSON
```

Start from the output of `services show` and change only the `factory` route. The save writes the route token to `.checkmate/routes/factory.token`. Give it to the external system. The actor of its claims is `factory:<name>`, for example `factory:ci`.

Checkmate requests no Factory work after a result. A person requests the build and the fix. The status names the command.

### The first build

A plan that waits for its first build has the state `needs_build`. Request the build:

```sh
checkmate factory build checkout
```

- The build is the build that the plan waits for, else the build of the plan request. With neither, Factory chooses the build. `--build <build>` names another build when the plan does not wait for a named build.
- `--source "<text>"` tells Factory what to build, for example a branch or a commit.
- A second request while the work is open returns the same work with `recorded: false`.
- Checkmate refuses a build that the plan has tested, and a build that an active instance serves.

While the work is open, the status names it: `Factory work <workId> (factory.build) is <state>.` Factory finishes the work with the build and the instance that serves it: a new instance, or an active instance that it redeploys. Checkmate checks the reply and records the delivery in the same write. The wait then ends. A plan in plan mode has the state `needs_plan` and waits on QA.

### The fix loop

1. QA records a defect: a claim of an exploration, or a failed test of a run. The plan has the state `defects_open` and waits on the factory.
2. Request the fix. Use one of these commands:

   ```sh
   checkmate factory fix checkout
   checkmate claim handoff checkout C1 C2
   ```

   `factory fix` takes each open defect of the plan that is in no open fix work and in no testable delivery: the claims and the runs with open defects. `claim handoff` takes only the claims that you name. A claim must be open, and `observed`, `confirmed`, or `accepted`. A claim or a run is in one open fix work at most. The claim view shows the work in `fix`, and `checkmate claim list` prints `fix=<workId>:<state>`.

3. Factory fixes the defects, starts the fixed build, and finishes the work with the build and the instance. The build must be new: no instance of the target serves it or served it, and the plan has not tested it. The instance is new, or it is an active instance that Factory redeploys. See [Deliver each build to one instance](#deliver-each-build-to-one-instance). The reply retires no instance. Retire an old instance with `checkmate target instance retire`.
4. Checkmate records the delivery in the finish write. The delivery is testable while its instance is active and serves its build, until the plan records evidence on that build. If a retest ends without evidence, test the same delivery again. The open defects stay out of new fix requests. When testable deliveries cover each open defect, the status is `needs_retest` on QA: `Factory delivered build shop-build-2 on instance fix-2 for C1, C2 (work <workId>).` When a defect is in no testable delivery, the status stays `defects_open` on Factory. It names each testable delivery with its retest line, and the lines that request a fix of the other defects.
5. Read the `next` lines and request the retest. If `retestAfterBuild` is on, Checkmate requests it after the delivery. To request a retest for a claim by hand:

   ```sh
   checkmate test checkout --build shop-build-2 --instance fix-2 --allow Read --allow Bash
   ```

   For a run defect, the `next` line is `checkmate run begin <runId> checkout@<revision> --build shop-build-2 --instance fix-2 --partial ready_only --retest-of <runId>`, for each run that the delivery names.

When you retire the instance of a delivery, or a later delivery redeploys it, its defects go back to Factory. `checkmate factory fix` can request them again.

### Deliver each build to one instance

A pipeline can deploy each build to the same staging environment. Register the environment once as an instance, for example `staging`. Then deliver each build to it, and leave `instance` out of the reply:

```json
{ "build": "shop-build-3", "instanceId": "staging" }
```

Checkmate records the redeploy in the finish write. `staging` then serves `shop-build-3`. `target instance list` gives the earlier builds in `earlierBuilds`. A delivery that was testable on the earlier build of `staging` is not testable now, and the status names the retest on `shop-build-3`.

A redeploy has these rules:

- The build is new. Checkmate refuses a build that `staging` or another instance served before.
- The instance is active. When the reply gives `instance`, its values must be the stored values.
- No test uses the instance. Checkmate refuses the finish while a lease holds it, a cleanup of its data is owed, a run on it has no result, an exploration on it is running, or open QA work needs the instance. The reason names the use. The claim stays open, so finish again when the instance is free, or deliver to a new instance ID.

To stop a fix, cancel its work: `checkmate work cancel <workId> --reason "<why>"`. Then request the fix again.

### An external consumer over HTTP

Start the review UI with `checkmate ui`. It writes its port to `.checkmate/ui.json`. The external system makes these calls with the route token. This example follows [`test/e2e/http-consumer.mjs`](../test/e2e/http-consumer.mjs). Replace the port with the port of the UI:

```sh
TOKEN="$(cat .checkmate/routes/factory.token)"
API=http://127.0.0.1:<port>/api/actions
call() { curl -s -X POST "$API/$1$3" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "$2"; }

call next_work '{}' '?wait=30'
call claim_work '{"workId":"<workId>","consumer":"ci","claimSeconds":600}'
call report_work '{"token":"<claim token>","seq":1,"items":[{"kind":"activity","text":"Builds shop-build-2"}]}'
call finish_work '{"token":"<claim token>","reply":{"build":"shop-build-2","instanceId":"fix-2",
  "instance":{"entries":{"web":"http://127.0.0.1:4174"}}}}'
```

1. `next_work` gives `work`: the next Factory work of the route, with `workId`, `type`, and `input`, or null.
2. `claim_work` gives the claim token in `token`. `consumer` is the name of the route.
3. `report_work` renews the claim. Send a report before the claim time ends.
4. `finish_work` gives the reply of the work type. For `factory.build`, give the build of `input.build` when it is not null. A reply that fails the check returns `rejected` with the reasons. The claim stays open, so correct the reply and finish again.

When the external system cannot do the work, it fails the work with `fail_work`: `token`, `cause`, and `reasons`.

### An external consumer with the CLI

An external system on the same computer can use the CLI in the workspace:

```sh
checkmate work next --service factory --wait 30 --json
checkmate work claim <workId> --consumer ci --kind external --json
export CHECKMATE_WORK=<claim token>
checkmate work finish --reply <<'JSON'
{ "build": "shop-build-2", "instanceId": "fix-2",
  "instance": { "entries": { "web": "http://127.0.0.1:4174" } } }
JSON
```

`work next` does not claim. Keep the token of `work claim`: Checkmate gives it once. `work finish` runs the same check as `finish_work`.

## Run the promoted tests

Promotion is an explicit oracle decision in both modes. It creates an immutable snapshot with its tests and provenance. Use permanent runs for recurring QA. The factory builds and starts the application, then gives the run an explicit build ID.

1. List the promotions and choose the exact latest snapshot:

   ```sh
   checkmate plan promotions checkout
   ```

2. Set the promotion ID from that output. This example uses `checkout@5`:

   ```sh
   PROMOTION=checkout@5
   CURRENT_BUILD=shop-build-3
   ```

3. Start the permanent run on the current build:

   ```sh
   checkmate run permanent run-3 checkout --build "$CURRENT_BUILD" \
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

The CLI requires `--build`. A build is any text on one line, up to 200 characters. Checkmate removes the spaces around it. `--promotion` is optional; use it to require one exact latest snapshot. Checkmate selects only the immutable tests in the promotion. A later draft cannot change that selection. A permanent run starts no exploration and creates no discovery gaps or potential-issue findings.

Checkmate refuses a missing, wrong-ticket, stale, empty, rejected, or withdrawn promotion before it starts the run or host. It does not fall back to an older snapshot. A rejected promoted revision blocks new permanent runs. For a promotion from a run, a withdrawn source-result acceptance also blocks them. If the promotion is withdrawn before the execute request or resume, Checkmate refuses those actions too. Check `checkmate plan promotions checkout` and fix the current plan or result before you promote again.

A permanent run can record failed assertions and evidence. Use an exploration or a normal run to check new behavior. A new promotion needs a new plan revision and the gate of the plan mode.

## Read status and recover

Run these commands when the next owner is unclear:

```sh
checkmate status checkout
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

Use `checkmate test` in a pipeline for QA on one build. It opens a plan in exploratory mode, explores, and stores the defects as a run. The run needs no harvest step.

```sh
checkmate test checkout --url http://127.0.0.1:4101 --source ticket.md \
  --build shop-build-2 --data environment --policy "The shop keeps no data." --allow Read --allow Bash
checkmate explore wait x-1 --timeout 540
checkmate export run findings-x-1 --format junit --out junit.xml
```

Replace `x-1` with the exploration ID in the `test` reply. Repeat `explore wait` while it prints `interrupted`. An exploration that can change data needs a data kind. Give `--reset "<command>"` with a command that restores the seed data, or `--data environment|isolation --policy "<text>"` when the environment or the replicants' isolation keeps the data safe. Checkmate refuses the exploration without one. Checkmate runs the recorded command when the exploration gets its lease, before its replicants start. A follow-up takes a new lease and prepares fresh data when the policy requires it.

The run ID is `findings-<explorationId>`. Each defect is one failed test. The defect of a findings run stays open until a retest run on a build with the fix closes it. Until then the plan is `defects_open`, also after the claim is closed, and the clean-rules gate names the defect. The other tests of the plan are not selected. The JUnit file marks each unselected test as `skipped` with its reason, for example the open gap that blocks it.

Before a pipeline starts the next step, check the owner:

```sh
checkmate status checkout --fail-on-blocked
```

Exit code 3 means an open blocking gap, or a wait on the oracle (see the table in the exit codes section). Read the questions with `checkmate status checkout` and stop.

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

For `qa.execute`, read the run `completion` in the work receipt. A receipt with `completed_with_errors` includes the checks the replicant recorded and an `unchecked` list with reasons. Use the run verdict and coverage to decide the next action.

A failed test outranks the other codes in `run show --gate`. Partial coverage never exits 0. A run with a deterministic check that the code did not verify never exits 0. The gate names the checks and the revise command. The gate also reports how many verdicts the agent judged (`judgedByAgent`), because those pass without a value comparison.

Code 3 always means the same thing: an open blocking gap waits for a decision. A plan with an open blocking gap exits 3 with `--fail-on-blocked`, even when its ready tests can run. Read `waitsOn` in the status to see whether the oracle or QA acts next. A plan in the state `ready_to_promote` waits on the oracle, so `--fail-on-blocked` exits 3 for it.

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

| Kind                     | Setup                                  | What Checkmate does                                                                                                                                                               |
| ------------------------ | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reset command            | `--reset "<command>"`                  | Runs the command at the lease grant of each run and exploration. Each instance has one lease slot.                                                                                |
| Reset by the environment | `--data environment --policy "<text>"` | Runs nothing. The pipeline gives each run fresh data.                                                                                                                             |
| Isolation                | `--data isolation --policy "<text>"`   | Runs nothing. Replicants create their own records and use the users the policy names.                                                                                             |
| Reset by Factory         | `--data factory [--policy "<text>"]`   | Runs nothing. Each instance has one lease slot. Factory prepares the data when a test work gets its lease and cleans it after release. See [Reset by Factory](#reset-by-factory). |

`--reset` and `--cleanup` do not go with `--data factory`.

The policy is text, or `--policy-file <path>` for a file that you own. Checkmate reads the file each time it needs the policy. The policy is a binding rule for every replicant, explorer, and execute child. The QA worker of `qa.plan` sees it too.

The core reset can use two hooks:

- `--reset "<command>"` is the prepare hook. A run and an exploration run it when their work gets its lease, before the replicants start. `run begin` does not run it. A test in a Claude Code session (`--session`) also runs it when it gets its lease. A follow-up takes a new grant, with prepare and cleanup when its reset policy requires them. See [Leases](reference.md#leases).
- `--cleanup "<command>"` runs when the work of the run or exploration ends. The cleanup is owed from the lease grant, and runs after the processes of its work are gone. `checkmate work recover` lists a cleanup that fails in `cleanupFailures`, and `lease list` names it. It does not change a test verdict.

Setup also takes `--hook-timeout <seconds>` (default 120). A prepare that fails or times out refuses the lease with the reason. The run stays `started` with no test, and the exploration is `failed`.

A reset command runs before each test that does not continue an earlier test of the same run, so one test's records do not change another test's counts. A test that depends on an earlier test in the run runs after it with no reset between. Setup takes `--reset-per-test off` for a reset that is too slow to run before each test. Then the reset runs only once, before the run.

Every hook gets `CHECKMATE_MARKER` in its environment. The marker is `qa-<workspaceNonce>-<runId>` for a run and `qa-<workspaceNonce>-<explorationId>` for an exploration. Use the value from the environment to name records in prepare and find them in cleanup. New exploration data prefixes start with that marker, for example `qa-abc123-x-1-a1-` for the first replicant and `qa-abc123-x-1-verify-` for the verifier. An exploration that started before Checkmate stored these prefixes keeps its original prefixes.

Standard output of prepare, up to 8 KB, becomes facts for the run. The children receive it in their prompts, and `run show --json` shows it in `request.facts`. Write only facts that are safe to show: test user names and record IDs. Never write a secret, a password, or a token. Reports show the kind and the policy. They do not show the hooks.

A hook is a shell command. It can call a script, or start a headless agent that uses your own skill. Checkmate does not drive a skill itself.

Example for an isolated instance of the demo CRM: the policy says to create records with the marker in their names, to use the listed test users, and never to change a record that the run did not create. Supply your own prepare and cleanup hooks if the instance needs them.

```sh
checkmate setup --url http://127.0.0.1:4173 --target crm --data isolation \
  --policy "Use a fresh record named with the run marker. Change only your own records."
```

A driver never writes a command, a policy, or a hook to get past a refusal. Ask the person for them.

### Reset by Factory

With `--data factory`, the profile has `reset.owner: factory`. Factory prepares and cleans the data. Checkmate runs no hook.

```sh
checkmate setup --target shop --data factory --policy "Factory gives each exploration a fresh tenant."
```

The prepare, at the grant:

1. A QA consumer claims a `qa.explore` work and calls `lease request`.
2. The write that grants the leases requests one `factory.prepare` work. Its input names the instance, the marker, the slot lease, and the leased resources. The QA work holds its leases.
3. Until Factory finishes the prepare, each `lease request` replies `preparing`, and `waitsFor` names the prepare work. The QA consumer waits and asks again. It does not use the target. The built-in QA consumer asks again by itself.
4. Factory prepares the data and finishes the work with `{"status":"completed","facts":"<text>"}`. The facts are safe text for the replicants, for example user names and record IDs. Give `""` when there are no facts.
5. The next `lease request` of the QA consumer stores the facts and replies `granted`. The replicants get the facts.

When Factory cannot prepare the data, it finishes with `{"status":"failed","reason":"<why>"}`, or fails the work. Then the next `lease request` gives the leases back and is refused with the reason. A cancelled or expired prepare work has the same effect. When the QA work ends first, Checkmate cancels the open prepare work in the same write. While the QA work holds the slot and the prepare has ended with no data, `lease list` says that the next `lease request` gives the slot back, and how to free it now: `checkmate work cancel <qaWorkId> --reason "<why>"`.

The cleanup, after the release:

1. The QA work ends, or gives its leases back. The slot stays held.
2. When no process of the QA claim is left, Checkmate requests one `factory.cleanup` work. `checkmate work recover`, `work finish`, `work fail`, `work cancel`, `lease request`, and the review UI request it.
3. Factory cleans the data of the marker and finishes the work with `{"status":"completed"}`. The result frees the slot. It does not change a verdict.
4. When Factory cannot clean the data, it fails the work with `work fail`. A finish with the status `failed` is refused. A failed or expired cleanup work does not free the slot. Checkmate requests the cleanup again.

`checkmate lease list` and `checkmate work show <workId>` say what holds the slot, with the cleanup work and the command. A person can free a held slot:

- Take the `factory.cleanup` work in the review UI, clean the data, and finish the work.
- Or clean the data by hand, then cancel the work: `checkmate work cancel <workId> --reason "<why>"`. The operator or the chat assistant can cancel it.

The slot of a Factory grant stays one slot until its hold ends, also when you change the data policy of the target while it is held.

Know these limits:

- Checkmate does not know the processes of an external Factory. After a cancel of the prepare work, the Factory consumer must stop its own prepare.
- Each grant that prepares data requests `factory.prepare`. This includes explorations, their follow-ups, and run execution. Each grant incurs its own Factory cleanup.
