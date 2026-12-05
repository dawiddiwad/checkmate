# CLI and record reference

If Checkmate reports that the workspace database came from an older version, move the `.checkmate` folder aside. Run setup to start a fresh workspace.

Use `checkmate --help` for the complete command list from the installed version. Add `--json` for structured output. Add `--workspace <path>` to use another project directory.

## Common sequence

| Purpose                                            | Command                                                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Set up a URL and local instance                    | `checkmate setup --url <url>`                                                                                                                     |
| Set up an app that is not a web app                | `checkmate setup --entry <name>=<value> [--entry <name>=<value>]` (for example `--entry app=<app ID> --entry device=<device ID>`)                 |
| Record the data policy of a target                 | `checkmate setup --target <targetId> --reset "<command>"` or `--data environment\|isolation --policy "<text>"`                                    |
| Correct the operations or endpoint of a web target | `checkmate setup --correct --target <targetId> --instance <instanceId> --url <url> [--operations <a,b>] [--environment <name>] [--build <build>]` |
| Replace an instance                                | `checkmate target instance replace <targetId> <instanceId> --entry <name=value> [--environment <name>] [--build <build>]`                         |
| Open a plan                                        | `checkmate plan open [planId] --target <targetId@revision> --objective <text> --source <file>`                                                    |
| Delegate a stage                                   | `checkmate delegate <setup\|plan\|revise\|execute> <subject>`                                                                                     |
| Review source requirements                         | `checkmate delegate spec <planId@revision>`                                                                                                       |
| See the next owner and action                      | `checkmate status <planId>`                                                                                                                       |
| Find work for the oracle                           | `checkmate inbox`                                                                                                                                 |
| Read new record operations                         | `checkmate log --after <rowid> --json`                                                                                                            |
| Start a run on a named build                       | `checkmate run begin <runId> <planId@revision> --build <build>`                                                                                   |
| Run a permanent snapshot                           | `checkmate run permanent <runId> <planId> --build <build>`                                                                                        |
| Accept or reject a result                          | `checkmate result accept\|reject <runId> --rationale <text>`                                                                                      |
| Promote passing tests                              | `checkmate plan promote <planId@revision> --run <runId> --build <build> --rationale <text>`                                                       |
| Export a report                                    | `checkmate export run <runId> --format <md\|html\|json\|junit>`                                                                                   |
| Start or stop the review UI                        | `checkmate ui` or `checkmate ui --stop`                                                                                                           |

The examples omit optional `--actor` and `--workspace` flags. Claude Code delegation needs `--allow <rule>` for each required tool. Pi delegation uses `CHECKMATE_HARNESS=pi` and omits `--allow` and `--claude-arg`. The host enforces its own permissions.

Delegated workers use the models that you save on the Settings page of the review UI. The `delegate` command and the `delegate_work` tool use the same rules:

- Execute workers and probes use the tester model and the tester effort.
- Setup, plan, and revise workers use the chat model and the chat effort.
- An empty model setting uses the default model of the harness.
- An explicit model of the caller takes precedence over the setting and its effort: `--claude-arg --model <id>` for Claude Code, or `CHECKMATE_PI_MODEL` for Pi.
- Checkmate sends a saved effort only when the host catalog advertises that effort for the model.

If the host refuses the saved model before the worker writes, the worker runs again on the harness default. The other workers of the same delegate call also use the harness default. The reply then has a reason and `modelFallback`, with the saved model and the refusal of the host. The recorded attempt has the same `modelFallback`. `observedModels` gives the models that ran.

## Targets that are not web applications

A target has the entry points that the recipes of its tools declare. The web tools (`node`, `playwright-cli`) declare `web`, a URL that must start with `http://` or `https://`. The Maestro tool declares `app` and `device`. Quick setup takes the entries by name. `--url <url>` is the short form of `--entry web=<url>`. `checkmate test` takes the same flags for a first setup.

```sh
checkmate setup --entry app=com.example.shop --entry device=<device ID> --target shop-app
checkmate setup --target shop-app --data environment --policy "The simulator is reset by hand."
```

Setup records the installed tools whose recipes fit the entries. A tool that needs an entry that you did not give is not recorded. Setup refuses an entry that no recipe declares, a value that does not match the pattern of its entry, and entries that no installed tool fits. The refusal names the entries that are missing. Setup runs the reachability checks that the recipes give. A recipe without a check leaves the instance not checked, and setup says so. A setup with only `--target` and a data flag records the data policy of a target that is set up and leaves its instances as they are.

The prompts of delegated workers name the entries from the profile, for example "the app and device entries", and the plan prompt lists the `observeFrom` values of the target tools. `checkmate plan request <planId>` prints them.

## Add a project tool recipe

Put one JSON file in the project’s `.checkmate/recipes/` folder. Match the file name to the recipe name. Use the optional `usage` field for tester notes. If present, give a non-empty list of Markdown lines. The built-in recipes include usage notes. Edit the file to update the recipe. Delete the file to remove it.

Run `checkmate recipe list --json` for built-in examples and for the `invalid` list with each file path and its validation problems. `checkmate recipe list` shows the same problems as text. Checkmate checks the files as it reads the catalog and refuses to use invalid recipes. Its refusal gives the file and what to edit. Built-in names are reserved. If custom names clash, Checkmate marks the later file invalid. Settings > Recipes shows the same catalog and reflects changes to the folder.

Saved targets and plans keep their records. Future recipe lookups use the current file by name. If you change entry points or capabilities, set up a target that fits the recipe. Review the plans that use changed observation or evidence values.

In `environment`, use literal values or the tester placeholders `{session}` and `{workFolder}`. To pass an instance entry such as `inventory` to a tool, use a command argument. A reachability command can use `{inventory}` in its argument list if the recipe declares that entry.

Review and share recipes in Git as project code. With `detect: path`, Checkmate looks for the CLI recipe name or the MCP recipe’s `server.command` on PATH. A recipe can tell Checkmate to run a reachability command or start an MCP server. Setup reachability commands check that the instance responds. The target and its skills set what testers may do. The host controls tester tool permissions and file writes.

### Salesforce CLI example

Save this as `.checkmate/recipes/sf.json`. Setup looks for `sf` on `PATH` and checks the org with a read-only SOQL query. [Salesforce CLI command reference](https://developer.salesforce.com/docs/platform/salesforce-cli-reference/guide/cli_reference_data_query.html)

```json
{
	"name": "sf",
	"capability": "salesforce",
	"kind": "cli",
	"purpose": "Read records from a Salesforce org.",
	"detect": "path",
	"entryPoints": [{ "name": "org", "kind": "value", "purpose": "Salesforce org alias." }],
	"reachable": [
		{
			"check": "command",
			"run": [
				"sf",
				"data",
				"query",
				"--query",
				"SELECT Id FROM Organization LIMIT 1",
				"--target-org",
				"{org}",
				"--json"
			]
		}
	],
	"environment": {},
	"workspaceFolders": [],
	"observeFrom": { "soql": "state" },
	"evidence": ["soql_result"],
	"usage": [
		"# Salesforce CLI",
		"",
		"Run sf data query --target-org <org entry> --query '<SOQL>' --json.",
		"Record the relevant result as soql_result evidence."
	]
}
```

Use an org alias that your Salesforce CLI already knows:

```sh
checkmate setup --target salesforce --entry org=my-sandbox --operations read_records
```

## Agent tools

The Claude Code plugin serves Checkmate actions through its local MCP server. The Pi package registers the same actions as native tools. The host gives each tool its workspace and role. An action takes named arguments. Its result gives the recorded state or a refusal with reasons and a next action.

Pi explorers use host tools and MCP servers for context when started by the extension or review UI, or when the CLI caller omits `--allow`. Their Checkmate actions are disabled. The tool policy limits built-in edits and writes to each tester's work folder. The review UI still asks about a call that its tool rules do not approve. Factory exploration with `--allow` and delegated stages use explicit tool sets.

| Work                        | Tools with the `checkmate_` prefix                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Inspect or correct a target | `list_targets`, `show_target`, `setup`, `replace_instance`                                                                |
| Plan and answer             | `open_plan`, `read_plan_request`, `save_plan`, `read_pending`, `revise_plan`, `edit_plan`, `answer_gap`                   |
| Explore                     | `start_test`, `test_status`, `pause_test`, `follow_test`, `next_tester_steps`, `tester_steps_started`, `tester_step_done` |
| Execute stored tests        | `begin_run`, `read_run`, `resume_run`, `record_check`, `close_test`, `record_finding`, `record_gap`                       |
| Start an independent worker | `delegate_work`                                                                                                           |
| Review state                | `status`, `inbox`                                                                                                         |

The operator opens requests and starts independent planners, revisers and testers. Only the assigned worker can save a plan or its revision, record a check, or close a test through a host tool. The launcher closes a test whose worker recorded all observed checks and records the final run outcome. A plan gap answer starts a reviser immediately. A question from exploration is recorded for follow-up testing. Give the person's exact answer.

Use the returned target, plan, and instance IDs for subsequent actions. To correct a web target, use setup with the `correct` field. To replace an instance, supply its complete entry values. A target correction applies to a plan before its first stored run. The first run pins the corrected profile. An exploration or run uses the replacement instance's URL in place of a superseded URL from that instance's history. Previously recorded runs retain their pinned profile and instance.

For a structured check, give only the observed item, for example `"400"` for HTTP status. Give `absent: true` after a successful read when the item is missing. Put the response and request details in `evidence: [{text, kind}]`. To attach a file, use `[{file, kind}]` with a fresh file from the run evidence directory. A successful call consumes the file. An incomplete test closed as an operational error keeps its observations without requiring a defect finding. A completed tester step can report a product defect. Give a step failure only for an agent or host failure.

For a presence or absence check, attach the action output verbatim. Checkmate compares the observation with the text attachments from that check. It searches for the named text without regard to case and at word boundaries. A contradiction makes the check inconclusive. The run shows the reason and retains the observation and evidence. An inconclusive check does not create a defect finding. A check with only non-text attachments keeps the result of its comparison with the expected value.

The CLI still serves scripts, factory stages, review UI chat, exports, permanent runs, approvals, permissions, and recovery operations. Checkmate's CLI and host tools validate supported actions with the same [action schemas](../plugin/contracts/actions.schema.json). Factory grants and target credentials stay with the host.

## Plans and contracts

A plan revision contains requirements, tests, and gaps. A test names its rules, capability, operations, preconditions, action, and assertions. An assertion has a known expected value. An unknown expected value belongs in an open gap.

Use `contains:TEXT` when the action output must include a value, or `absent:TEXT` when it must exclude one. For example, use `absent:NUT-2` to check that the output excludes that SKU. Plan save refuses prose expectations such as `NUT-2 absent` and `NUT-2 present`.

Use the JSON Schemas as the contract:

- [Plan candidate](../plugin/contracts/plan-candidate.schema.json): fields a planner can save.
- [Plan](../plugin/contracts/plan.schema.json): stored revisions and computed fields.
- [Target profile](../plugin/contracts/profile.schema.json) and [instance](../plugin/contracts/instance.schema.json).
- [Run result](../plugin/contracts/result.schema.json), [finding](../plugin/contracts/finding.schema.json), and [gap](../plugin/contracts/gap.schema.json).
- [Journal entries](../plugin/contracts/journal-entry.schema.json). Checkmate validates each entry before it adds the build from the exploration.
- [Extracted rules](../plugin/contracts/worker-rule.schema.json) and [verification results](../plugin/contracts/verification.schema.json). Checkmate records valid items and reports refused items by index. It assigns rule IDs.

An instance can declare which build it serves. A run or exploration can start on that instance only for that build.

Setup and testing commands validate input shapes before they change records or contact the application. The CLI, review forms, and host actions use the same contracts for those inputs. Run checks and test closings use the action contract before they record evidence or outcomes.

The planner saves only the candidate fields. Checkmate calculates readiness, coverage, decisions, and revision digests. Do not write those derived values into a candidate. The schemas are authoritative when an example differs.

## Status and decisions

`checkmate status <planId>` names the state, the owner, the blockers, and suggested `next` commands. Read the reasons and current record before acting. The `next` command is a hint with placeholders; replace each placeholder with the current value.

Common states:

| State               | Owner   | Meaning                                         |
| ------------------- | ------- | ----------------------------------------------- |
| `ready_to_test`     | QA      | A plan can start its first test or exploration. |
| `needs_answers`     | oracle  | A blocking gap or run gap is open.              |
| `needs_revision`    | planner | An oracle answer needs a new plan revision.     |
| `needs_approval`    | oracle  | The latest revision needs approval.             |
| `ready_to_run`      | QA      | A test can start.                               |
| `run_in_progress`   | QA      | A run is started.                               |
| `defects_open`      | factory | QA recorded a defect that needs a fix.          |
| `needs_retest`      | QA      | A ready test needs a current result.            |
| `awaits_acceptance` | oracle  | QA finished; the result needs a decision.       |
| `accepted`          | none    | The oracle accepted the required results.       |

For a pipeline, read the exit code, not only the text. The exit-code table for each command is in [Factory workflows](factory.md#exit-codes-for-a-pipeline). `checkmate status <planId>` exits 0 by default, also when the plan waits on the oracle. Add `--fail-on-blocked` to exit with code 3 when an open blocking gap exists or `waitsOn=oracle`. Code 1 means a rejected or failed command. Code 0 means completed or `needs_decision`. A pipeline that needs the decision state must use `--fail-on-blocked` or read the `waitsOn` line.

A command can return `needs_decision` when a person must decide or provide input. Read each `reason:` line. It is not the same as a command failure. A `rejected` response lists a gate or validation reason. Correct that reason before retrying.

An answer is pending until the planner applies it. Approval applies to one revision. A result decision applies to one recorded run. Acceptance means the record is correct; it does not mean that every test passed or that Checkmate released the application.

## Run recovery

A stopped process does not complete its run. Checkmate keeps the record and any evidence already written. Read the open tests before resuming:

```sh
checkmate run show <runId>
checkmate run resume <runId>
```

Resume checks the current instance, profile, and gate. It records a new attempt and lists the open tests. `run begin` and `run resume` also print a `rejection` line for each open rejection that covers a test of the run, with the reason of the oracle. A permanent run has none. It does not run test actions. If you cannot safely continue a test that may have changed the application, close it as `error` and explain why. Read [Local human-oracle QA](local-qa.md#review-a-result-and-retry) for the full procedure.

## Promotion and permanent runs

`plan promote` records an explicit oracle decision. It requires a completed, accepted, passing run of the latest plan revision on the latest recorded build, with evidence for every assertion. Every rule must have a test, every test must pass in that one run, and no gap, question, or claim can remain open.

The promotion creates an immutable test snapshot. Later plan edits do not change it. `run permanent` requires an explicit `--build` and uses the most recent promotion by source revision if it remains valid. Use `--promotion` to require that exact snapshot. It starts no exploration and accepts no discovery findings. Checkmate refuses a wrong, stale, empty, rejected, or withdrawn promotion; it does not fall back to an older snapshot.

See [Factory workflows](factory.md) for the three complete paths and the ownership rules.

## Work

A work is one unit that Checkmate hands to a service. Its type names the service, for example `qa.explore`. The [work envelope](../plugin/contracts/work.schema.json) does not change after the request. Checkmate requests oracle work itself. No command requests work of another service in this version. The commands below read and handle work that exists.

```sh
checkmate work list [--open] [--service <qa|factory|oracle|assistant>] [--subject <id>]
checkmate work show <workId>
checkmate work next [--service <service>] [--type <type>]... [--wait <seconds>]
checkmate work claim <workId> --consumer <name> [--kind <builtin|external|human|session>] [--seconds <n>]
checkmate work report [--token <token>] --seq <n> [--items]
checkmate work finish [--token <token>] [--reply]
checkmate work fail [--token <token>] --cause <cause> --reason <text> [--reason <text>]
checkmate work cancel <workId> --reason <text>
```

Checkmate derives the state of a work from its events and the clock. No command writes a state.

| State       | Meaning                                                                              |
| ----------- | ------------------------------------------------------------------------------------ |
| `requested` | The work waits for a claim. An expired claim with attempts left also goes back here. |
| `claimed`   | One consumer holds the work until the claim expires.                                 |
| `result`    | The completion check passed. This state is final.                                    |
| `failed`    | The consumer failed the work with a fixed cause. This state is final.                |
| `expired`   | The deadline passed, or the last attempt expired. This state is final.               |
| `cancelled` | A person or Checkmate stopped the work. This state is final.                         |

`work next` does not claim. `work claim` gives a claim token once. Keep the token. Checkmate stores only its SHA-256 digest. The operation log does not get the token. A claim expires after `--seconds`. The default is the claim time of the route of the service, or 120 seconds. A claim of the kind `human` has another default: 8 hours, or `claimSeconds` of the service when the effective route of the work type is `human`. Each accepted `work report` renews it. Give a higher `--seq` for each report. Checkmate ignores a repeated `--seq`. `--items` reads a JSON array of progress items on standard input. One report is one progress event. A report without items renews the claim. A `process` item needs a built-in consumer.

`work finish` runs the completion check of the work type. `--reply` reads the JSON reply on standard input. A check that fails returns `rejected` with reasons. The claim stays open, so repair and finish again. A repeated finish with the same token returns the stored reply. A finish with an old token is refused.

The `work report`, `work finish`, and `work fail` commands read the token from `--token`, or else from `CHECKMATE_WORK`. Set `CHECKMATE_WORK` to the token when a consumer writes records under its claim. This applies to the commands of the plugin CLI and to the action tools. Each of these write commands then records the work ID in its operation. A token that is not live refuses the write before it changes a record. Checkmate checks the claim again inside the transaction of each write. `checkmate delegate` and the workers that it starts do not check `CHECKMATE_WORK` in this version.

Before each write command of `work`, Checkmate records the pending requeues and expiries. A read shows the derived state and writes nothing.

### Work over HTTP

An external system can take work through the UI server while `checkmate ui` runs. Send each call as `POST /api/actions/<action>` to the URL that `checkmate ui` printed. The body is the JSON input of the action. The reply is the JSON reply of the action, with HTTP status 200.

| Action        | Input                                                      |
| ------------- | ---------------------------------------------------------- |
| `next_work`   | `service`, `types`. Add `?wait=<0-60>` to wait for a work. |
| `claim_work`  | `workId`, `consumer` (the route name), `claimSeconds`.     |
| `report_work` | `token`, `seq`, `items`.                                   |
| `finish_work` | `token`, `reply`.                                          |
| `fail_work`   | `token`, `cause`, `reasons`.                               |

Each call needs `Authorization: Bearer <route token>` and no `Origin` header. Each external route of the `services` setting has one token in `.checkmate/routes/<key>.token`. The key is the entry of the route in the setting: a service, for example `qa`, or a work type, for example `qa.execute`. Two routes with the same name have two tokens. A save of the `services` setting makes the token file of each new external route. When the save gives a route key to another external name, or takes the key away from an external consumer, Checkmate deletes the old token and writes a new one. The old token then stops working. A save that cannot write a token file says so: the reply has the reason, and Settings > Services shows it. The other routes keep their tokens. `checkmate ui` also makes each missing token file when it starts. Give the token to the external system. Add `.checkmate/routes/` to `.gitignore`.

A token file must have mode 0600. Checkmate does not use a token from a file that the group or others can read or write. It writes a new token to a new file with mode 0600 and replaces the old file. Give the new token to the external system.

A route token sees and claims only the work that its route owns. Checkmate checks this again inside the transaction of each write, after it gets the write lock. A claim records the route name as the consumer, the kind `external`, and the actor `<service>:<name>`, for example `qa:ci-runner`. The claim token in `report_work`, `finish_work`, and `fail_work` works as it does in the CLI.

| HTTP status | Meaning                                                              |
| ----------- | -------------------------------------------------------------------- |
| 200         | The reply of the action. Read its `status`.                          |
| 403         | The call has no valid route token, or it has an `Origin` header.     |
| 404         | HTTP does not serve this action.                                     |
| 500         | Checkmate could not read the route tokens. The text gives the cause. |

[`test/e2e/http-consumer.mjs`](../test/e2e/http-consumer.mjs) is a sample consumer.

### Work in the review UI

A person can consume each work type in the review UI. Activity lists the open work first. Open a work to see its page at `/work/<workId>`. The page shows the state, the route, the claim, the input, and the events of the work.

| Action    | What it does                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Take      | Claims work that has no live claim, with the kind `human`. The route does not matter. A stranded work can also be taken.             |
| Take over | Ends the live claim of another consumer and claims the work for you. Checkmate refuses what the old consumer writes after this.      |
| Report    | Records one progress line and renews the claim.                                                                                      |
| Finish    | Runs the completion check of the work type. A check that fails shows its reasons. The claim stays open, so correct and finish again. |
| Fail      | Fails the work with a fixed cause and one or more reasons. Confirm the fail before Checkmate records it.                             |
| Give back | Ends your claim. The work goes back to `requested` and waits for the next consumer.                                                  |
| Stop      | Cancels the work. A reason is necessary.                                                                                             |

A take records the actor name of the review UI as the consumer. A human claim lasts 8 hours. When the effective route of the work type is `human` and its service has `claimSeconds`, the claim lasts that time. The effective route is the route of the type, or the route of the service when the type has none. A take over and a take after a give back are new claims with a new number. A claim that is taken over or given back does not use an attempt of the work. A claim that expires uses one. When a claim expires and no attempt is left, the work ends as `expired`.

Each form of the work page acts only under the claim that the page showed. After a take over or a new take, load the page again.

After a take over from a built-in runner, the runner needs some seconds to end. Until it has ended, the page shows a warning and does not offer Finish, and Checkmate starts no new runner for the work. Do not act on the target before the warning is gone.

The review UI keeps the claim token in `.checkmate/claims/<workId>` with the mode `0600`. Checkmate does not show the token on the page or write it to the operation log. To write records under the claim from a shell in the workspace, run the line that the work page shows:

```bash
export CHECKMATE_WORK="$(cat .checkmate/claims/<workId>)"
```

The page uses the token only when the actor of the browser holds the claim. Checkmate does not use a token file that other users can read. Add `.checkmate/claims/` to `.gitignore`.

Oracle work is a decision. The work page links to Needs you, and you decide the work there. The `assistant` service has no route, and a person cannot take its work.

### Routes

A route names the consumer of a service or of one work type. Settings > Services in the review UI edits the routes. `checkmate services save` saves the whole setting from JSON on standard input, and `checkmate services show` prints it. The setting is `services`. The [services schema](../plugin/contracts/services.schema.json) gives its shape.

| Consumer   | What happens after the request                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------- |
| `builtin`  | Checkmate starts a detached runner, `checkmate work run <workId>`. The runner claims the work. |
| `session`  | The host session takes the work.                                                               |
| `external` | Nothing. The external system polls and claims. Its route needs a `name`.                       |
| `human`    | Nothing. A person takes the work.                                                              |

- A work type route wins over the route of its service. The defaults are QA `builtin`, Factory `human`, and Oracle `human`.
- `oracle.approve` and `oracle.accept` are guarded. The route of the oracle does not apply to them. They stay with a person until you give each of them a work type route. A person can always decide them. A claim of another kind decides them only when the route of that type names its kind.
- `plan promote` is guarded and has no route. Checkmate refuses it under a work claim.
- A built-in oracle route needs `"confirmed": "ai-oracle"`. With a built-in AI oracle, the rule that target content cannot authorize a change has no guard. The agent that reads the target also decides.
- `assistant.turn` has no route. Checkmate refuses a route for it.
- A person can take any work that has no live claim, whatever its route says.
- `claimSeconds` of a service route is the default claim time of its work. `harness` of a built-in route is `claude` or `pi`. Without it, the runner uses the coding harness of the workspace. The host keeps the models, the credentials, and the permissions.

The runner claims the work as `<service>:<harness>`, for example `qa:claude`, with the kind `builtin`. Checkmate checks the route again inside the write of the claim. A claim with the kind `builtin` needs a built-in route. The runner gives the claim token to the built-in consumer of the work type in `CHECKMATE_WORK`, and an abort signal. The signal stops the consumer when the claim is no longer live, for example after a cancel or an expiry. The runner ends 10 seconds later. A work type that has no built-in consumer in this version fails with the cause `agent_unavailable`. The runner writes its output to `.checkmate/tmp/work-<workId>.log`.

Checkmate starts at most one runner for each attempt of a work. It marks the attempt in `.checkmate/tmp/runners/` and starts `checkmate work run <workId> --attempt <n>`. That runner claims only the attempt it was started for. Checkmate starts runners after a request, after each write command of `work`, and every second while the review UI runs. The review UI also records the pending requeues and expiries every second. The runner checks its claim on a read-only store.

- A runner that cannot start leaves the attempt unmarked and the work `requested`. The reply of the request says so in `runner`. The next start tries again.
- A runner that starts but stops before it claims leaves its attempt marked. Checkmate does not start that attempt again. `work list` and `work show` show the runner as `stranded`, Settings > Services shows a notice, and the review UI writes it to its log. Run `checkmate work run <workId>` to take the work. When a claim of a later attempt expires, Checkmate starts a runner for the next attempt as usual.

`assistant.turn` has no route, so Checkmate starts no runner for it.

`next` holds the links that request the next work automatically: `reviseAfterAnswer`, `fixAfterAcceptedClaim`, `retestAfterBuild`, `planAfterBuild`, and `exploreAgain` with `maxExplorations`. Each link is off by default. In this version no link requests work yet.

### Oracle work

Each of these five waits on the oracle is one `oracle.*` work. Other waits stay as they are: a paused session test, a planner request, and a setup request are not oracle work.

| Type             | Subject                           | Input fields                          | Decision commands                |
| ---------------- | --------------------------------- | ------------------------------------- | -------------------------------- |
| `oracle.answer`  | plan ID                           | `planId`, `gapId`                     | `gap answer`                     |
| `oracle.approve` | plan ID                           | `planId`, `revision`, `sha256`        | `plan approve`, `plan reject`    |
| `oracle.accept`  | run ID                            | `runId`, `planId`, `sha256`           | `result accept`, `result reject` |
| `oracle.triage`  | plan ID                           | `planId`, `claimId`                   | `claim accept`, `claim reject`   |
| `oracle.permit`  | exploration ID or chat message ID | `askerId`, `requestId`, `who`, `tool` | `explore permit`                 |

Checkmate requests the work in the transaction of the record that creates the wait. A decision command finishes the work in its own operation. The same decision in the review UI also finishes it. A decision with no claim token takes the work as a person. If a consumer holds a live claim, the decision takes the work over, and the old token stops working. A consumer that holds the claim sets `CHECKMATE_WORK` to its token and runs the decision command. `work finish` alone is refused and names the decision command.

The claim token of an oracle work decides only the wait of that work. Each decision command checks this inside its write, before it records the decision. The check does not depend on the state of the other work: a decision on another wait under that token is refused when the other work is open, failed, expired, or missing, and nothing is written. A claim token of other work decides an unguarded wait as a person, and never a guarded one.

A wait that ends with no decision cancels its work. When a work is cancelled and its wait is still open, the next write requests a new work. Checkmate does not request a failed or expired work again. Its wait stays in the inbox, and a person decides it with the same decision command or in the review UI. When that wait ends, Checkmate adds the event `wait_ended` to the failed or expired work. If the same wait opens again later, it is a new wait and gets new work. The key of `oracle.approve` includes the SHA-256 digest of the plan revision, so a plan that changes gets new approval work. `oracle.permit` has the deadline of the held permission request, 590 seconds by default. The hold and the work end at the same time. Checkmate does not request it again.

The dedupe key of an oracle work is its type and the SHA-256 digest of the identity fields of the wait, for example the plan ID and the gap ID. Two different waits cannot have the same key. A dedupe key is unique among the unfinished works of one type.

`checkmate inbox` lists the waits with their oracle work. In `--json`, each item has `work.workId`, `work.state`, `work.claim`, and `work.failure`. The text output adds a column that says what happened to the work: `claimed:<consumer>`, or a sentence such as `oracle-bot failed this work: <reasons> Checkmate does not request it again. Decide it yourself.`

If Checkmate cannot read the waits of one plan, the other plans are not affected. Their writes continue. The open work of that plan stays open. `checkmate inbox` shows a `problem` line with the plan ID and the reason, `--json` has `problems`, and the review UI shows the same notice in Needs you. An oracle work that cannot be read is handled the same way: the other waits are not affected, the work stays as it is, and the inbox shows its wait as a problem.

A rejected plan revision is a finished decision, so it is not in the inbox. `checkmate status` and the plan page show the rejection and its rationale. The next step is `plan edit`, which a person starts.

An external oracle uses these steps:

```sh
checkmate work next --service oracle
checkmate work claim <workId> --consumer <name>
CHECKMATE_WORK=<token> checkmate gap answer <planId> <gapId> --kind clarify --value "<answer>" --rationale "<why>"
```

## Record and limits

The record is `.checkmate/checkmate.db` in the workspace. Ignore `.checkmate/checkmate.db*`, `.checkmate/tmp/`, `.checkmate/routes/`, and `.checkmate/ui.json` in Git. Keep `.checkmate/recipes/` trackable. Export data when you need a file to share:

```sh
checkmate export plan <planId@revision> --format md --out plan.md
checkmate export run <runId> --format html --out run.html
```

Checkmate records evidence and decisions. It does not verify that a source is true, judge a model, start the application, or enforce host permissions. For a pre-build review, source matching checks that a quote exists in the named local file; it does not judge the reviewer’s conclusion.

`checkmate log --after <rowid> --json` returns operations after a saved row ID, oldest first. A factory can poll this record and notify its oracle. Checkmate does not send notifications.
