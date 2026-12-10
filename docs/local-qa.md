# Local QA with a human oracle

Use this path when a person makes the decisions and an installed host does the planning or test work. The person is the oracle. The host supplies the model and permissions. Checkmate stores the record and evidence.

Use **Replicants** to inspect exploration agents and **Settings › Coding harness › Dolls** to choose harness models.

## Before you start

- Install Node.js 24.12.0 or later and the Checkmate CLI. Follow [Start Checkmate](start.md).
- Start the application on a local URL that the workspace can reach.
- Configure Claude Code or Pi if the built-in QA consumer will plan or test. A person can make oracle decisions without a model.
- Install Playwright CLI only if the tests use a browser. Playwright CLI uses an installed Chrome, or a browser that `playwright-cli install-browser` installs. To use another browser, name its executable in `.playwright/cli.config.json` under `browser.launchOptions.executablePath`. Setup checks that this executable runs.

## Start a change

1. Change to the application workspace.
2. Start the review UI:

   ```sh
   checkmate ui
   ```

3. Open the printed URL.
4. If you need a different harness, set it in **Settings › Coding harness**.
5. If no target exists, enter the app URL in **Set up the application** and submit the form. The new-change form then opens.
6. Otherwise, choose **New change**.
7. Enter the ticket file or paste the ticket text.
8. Review the plan name, build ID, mode, and test level. The default mode, **Explore now**, tests at once. **Plan after the build** waits for the build, then QA writes the rules and the tests.
9. Select **Start the test**.

The first-run form sets up the target and its local instance. Checkmate records the profile and test work in `.checkmate/checkmate.db`. It does not start the application.

If setup says the app is unreachable, start it or correct the URL, then submit the form again. If a source file is missing, add it to the workspace and retry. Do not continue with a guessed source or build.

## Answer a gap and continue

The first exploration saves plan revision 1. Its source rules become requirements. Each checked rule gets a test. Each unchecked rule gets an open gap. An open question stays with the exploration. Status then names the questions and gaps that wait for you.

Run the inbox to find work that waits for the oracle:

```sh
checkmate inbox
```

Inspect the plan that waits for you:

```sh
checkmate status checkout
```

Replace `checkout` and `G2` with the IDs that Checkmate prints.

Read the `next` line in status. Answer a gap with the decision and its reason:

```sh
checkmate gap answer checkout G2 --kind clarify \
  --source ticket.md --value "Customers can refund eligible orders for 30 days after delivery." \
  --rationale "Product owner decision."
```

The answer is pending. It does not change the plan. If the `reviseAfterAnswer` link is enabled, Checkmate requests the revision. Otherwise, ask QA to apply the answer. Then inspect the revision:

```sh
checkmate qa revise checkout --wait 3600
checkmate status checkout
```

For Pi, set `CHECKMATE_HARNESS=pi` when you run the CLI and omit `--allow`. For Claude Code, the workers get the replicant rules of the workspace from the Settings page. Give `--allow` rules to replace them for one request. The host enforces the permissions.

Approve only the latest revision that you reviewed:

```sh
checkmate plan approve checkout@2 --rationale "The tests match the ticket and answers."
```

Replace `checkout@2` with the latest revision. Status reports `needs_approval` until the required approval exists. If the target does not require plan approval, skip this step.

## Test again and promote

These steps apply to **Explore now**, the default mode in **New change**. After each test, Checkmate adds a stored test to the plan for each rule that got a verdict. Status lists what is not clean, for example a rule with no verdict, an open question, an answer that no test on the build used, an open claim, or an open run defect. An open question that does not block testing keeps the state `ready_to_test`. A verdict counts only for the current text of its rule: after you change a rule, test it again. A defect of a run, also of the findings run of a test, stays open until a retest run closes it. Test again on the current build until the rules are clean:

```sh
checkmate test checkout --build "$BUILD" --allow Read --allow Bash
checkmate status checkout
```

When status reports `ready_to_promote`, promote the tests. Use the revision and the build that status names. No run is needed:

```sh
checkmate plan promote checkout@3 --build "$BUILD" --rationale "The rules are clean."
```

The promoted tests are permanent. See [Run the promoted tests](factory.md#run-the-promoted-tests).

## Review a result and retry

Open the run and inspect its observations and evidence. If the record is correct, accept it, including when it reports a real defect:

```sh
checkmate run show run-1
checkmate result accept run-1 --rationale "The evidence matches the observed behavior."
```

Acceptance says that the record is correct. It does not say that the application passed. If the record is false or incomplete, reject it and explain what QA must change:

```sh
checkmate result reject run-1 --rationale "The evidence does not show the full checkout. Retest with a full-page capture."
checkmate status checkout
```

For a real defect, give its evidence to the factory. The factory fixes the application and supplies a distinct build. Start a new run with a new ID and the current plan revision:

```sh
checkmate run begin run-2 checkout@2 --build "$FIXED_BUILD" \
  --instance local --partial ready_only --retest-of run-1
checkmate qa execute run-2 --wait 3600
checkmate run show run-2
```

A retest worker for a test that the rejected run covers gets the rejected run ID and your reason. Write the reason for the whole run: a worker uses it only where it applies to its own test. A permanent run does not get it.

Replace the example plan revision and run IDs with the current values. The `run-1` commands above use the same IDs as this example. For Pi, set `CHECKMATE_HARNESS=pi`. Accept the new result only after you inspect its evidence and retest verdicts.

**Modem** (F5) opens Activity. It lists open work, tests, follow-ups, and chat messages. Open an entry to inspect its status. Open a work to take it and finish it in the review UI. See [work in the review UI](reference.md#work-in-the-review-ui).

An exploration that you start with `--session` runs in its Claude Code session. Checkmate starts no process for it. A follow-up that you start in the review UI waits until that session continues the test. Tell the session to continue, or run `checkmate explore next <explorationId>` there. When the session does not continue, stop the test on its page or in Activity. Checkmate records the stop and gives the session no more work. It cannot end the agents of the session. End them in the session.

In a chat, ask the assistant to read the plan, record your answer to a gap, or edit the plan. It runs only the Checkmate commands for reading records and for the record writes that you ask for in the chat. Any other command, and any command that changes the application, waits for your permission. If nobody answers in about 10 minutes, Checkmate denies the command and the reply goes on without it.

If a process stops, the run stays in the record. First read the reason and decide whether its actions are safe to continue. Then resume the same run:

```sh
checkmate run resume run-1
checkmate qa execute run-1 --wait 3600
```

`resume` rechecks the instance, profile, and run gate. It records a new attempt and lists the open tests. It does not run test actions. If you cannot safely continue a test, close it with a reason:

```sh
checkmate run close run-1 T2 --outcome error --reason "Could not resume safely."
```

See [CLI and record reference](reference.md#run-recovery).

Stop the review UI when you finish. The record stays in the workspace:

```sh
checkmate ui --stop
```
