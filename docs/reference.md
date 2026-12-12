# CLI and record reference

This version uses schema version 25 of the workspace database. Each chat turn is `assistant.turn` work. Checkmate refuses a database of an older version and does not upgrade it. If Checkmate reports that the workspace database came from an older version, move the `.checkmate` folder aside. Run setup to start a fresh workspace.

Use `checkmate --help` for the complete command list from the installed version. Add `--json` for structured output. Append `--workspace <path>` to a command to use another project directory.

## Common sequence

| Purpose                                            | Command                                                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Set up a URL and local instance                    | `checkmate setup --url <url>`                                                                                                                     |
| Set up an app that is not a web app                | `checkmate setup --entry <name>=<value> [--entry <name>=<value>]` (for example `--entry app=<app ID> --entry device=<device ID>`)                 |
| Record the data policy of a target                 | `checkmate setup --target <targetId> --reset "<command>"`, `--data environment\|isolation --policy "<text>"`, or `--data factory`                 |
| Correct the operations or endpoint of a web target | `checkmate setup --correct --target <targetId> --instance <instanceId> --url <url> [--operations <a,b>] [--environment <name>] [--build <build>]` |
| Replace an instance                                | `checkmate target instance replace <targetId> <instanceId> --entry <name=value> [--environment <name>] [--build <build>]`                         |
| Open a plan                                        | `checkmate plan open [planId] --target <targetId@revision> --objective <text> --source <file> [--mode <exploratory\|plan>] [--build <build>]`     |
| Change the mode of a plan                          | `checkmate plan mode <planId> <exploratory\|plan> --rationale <text>`                                                                             |
| Request a QA stage                                 | `checkmate qa <setup\|plan\|revise\|execute> <subject>` (`qa plan` also takes `--build <build>`; the default is the build of the plan request)    |
| Request a build from Factory                       | `checkmate factory build <planId> [--build <build>] [--source <text>]`                                                                            |
| Request a fix from Factory                         | `checkmate factory fix <planId>` (each open defect) or `checkmate claim handoff <planId> <claimId...>` (chosen claims)                            |
| Wait for the end of a work                         | `checkmate work wait <workId>`                                                                                                                    |
| See the next owner and action                      | `checkmate status <planId>`                                                                                                                       |
| Find work for the oracle                           | `checkmate inbox`                                                                                                                                 |
| Read new record operations                         | `checkmate log --after <rowid> --json`                                                                                                            |
| Start a run on a named build                       | `checkmate run begin <runId> <planId@revision> --build <build>`                                                                                   |
| Run a permanent snapshot                           | `checkmate run permanent <runId> <planId> --build <build>`                                                                                        |
| Accept or reject a result                          | `checkmate result accept\|reject <runId> --rationale <text>`                                                                                      |
| Promote an exploratory plan                        | `checkmate plan promote <planId@revision> --build <build> --rationale <text>`                                                                     |
| Promote a plan in plan mode                        | `checkmate plan promote <planId@revision> --run <runId> --build <build> --rationale <text>`                                                       |
| Export a report                                    | `checkmate export run <runId> --format <md\|html\|json\|junit>`                                                                                   |
| Start or stop the review UI                        | `checkmate ui` or `checkmate ui --stop`                                                                                                           |

The examples omit optional `--actor` and `--workspace` flags. The built-in QA consumer gives Claude Code the replicant rules of the workspace. `--allow <rule>` replaces them for one request. Pi stage work uses `CHECKMATE_HARNESS=pi` and omits `--allow` and `--claude-arg`. The host enforces its own permissions.

Choose dolls for the built-in QA consumer in **Settings › Coding harness › Dolls**. A doll is a harness model. The `qa` commands and the `request_work` tool use the same rules:

- Execute workers and probes use **Doll for replicants** and its reasoning effort.
- Setup, plan, and revise workers use **Doll for chats** and its reasoning effort.
- An empty model setting uses the default model of the harness.
- An explicit model of the caller takes precedence over the setting and its effort: `--claude-arg --model <id>` for Claude Code, or `CHECKMATE_PI_MODEL` for Pi. You can also give each host argument with an equals sign, for example `--claude-arg=--model --claude-arg=<id>`.
- Checkmate sends a saved effort only when the host catalog advertises that effort for the model.

If the host refuses the saved model before the worker writes, the worker runs again on the harness default. The other workers of the same work also use the harness default. The usage in the progress of the work then has `modelFallback`, with the saved model and the refusal of the host. `checkmate work wait` gives `modelFallback`, and `observedModels` with the models that ran.

## Targets that are not web applications

A target has the entry points that the recipes of its tools declare. The web tools (`node`, `playwright-cli`) declare `web`, a URL that must start with `http://` or `https://`. The Maestro tool declares `app` and `device`. Quick setup takes the entries by name. `--url <url>` is the short form of `--entry web=<url>`. `checkmate test` takes the same flags for a first setup.

```sh
checkmate setup --entry app=com.example.shop --entry device=<device ID> --target shop-app
checkmate setup --target shop-app --data environment --policy "The simulator is reset by hand."
```

Setup records the installed tools whose recipes fit the entries. A tool that needs an entry that you did not give is not recorded. Setup refuses an entry that no recipe declares, a value that does not match the pattern of its entry, and entries that no installed tool fits. The refusal names the entries that are missing. Setup runs the reachability checks that the recipes give. A recipe without a check leaves the instance not checked, and setup says so. A setup with only `--target` and a data flag records the data policy of a target that is set up and leaves its instances as they are.

The prompts of the QA stage workers name the entries from the profile, for example "the app and device entries", and the plan prompt lists the `observeFrom` values of the target tools. `checkmate plan request <planId>` prints them.

## Edit, archive, and delete records

| Change                  | CLI                                                                          |
| ----------------------- | ---------------------------------------------------------------------------- |
| Save a profile revision | `checkmate target edit <targetId> [--expect-sha <digest>]`                   |
| Edit instance values    | `checkmate target instance edit <targetId> <instanceId>`                     |
| Edit resource values    | `checkmate target resource edit <targetId> <instanceId> <kind> <resourceId>` |
| Save a plan revision    | `checkmate plan edit <planId> --patch [--expect-sha <digest>]`               |

Use the same plan patch before the first revision. Set the target at the top level and edit request fields under `request`. To reorder records after applying additions and removals, give every remaining ID once in `requirementsOrder`, `testsOrder` or `gapsOrder`. Use null to clear an optional assertion field. To change a resource identity, give `kind` or `resourceId` in its patch. This retires the old identity and creates the new one in one write. Release its lease before renaming it.

Send a JSON object on standard input. For a profile, give the fields to change. Give `null` to remove an optional field. For an instance or resource, give the fields to change. For a plan patch, use `requirements`, `tests` and `gaps` to edit by ID. Give `target` to change the pinned target profile. Give `request` to edit the title, subject, objective, context, tools, mode, build or references. The digest check uses the current revision. An edited plan needs a new approval when its policy requires one.

```json
{
	"request": {
		"references": ["checkout", "brief://checkout#refunds"]
	}
}
```

Give any array of strings for `references`. Use `--reference` once for each string on `plan open` or send the array in the plan request JSON. Plan show, plan request, briefs and reports include the strings.

Use `archive` or `unarchive` after `plan`, `target`, or `target instance`. Give the same IDs as for edit. Archive keeps history, named reads, and existing Oracle waits. It stops new work. Archiving a target keeps its plans and instances. Use `list --archived` to find records to restore.

Use `delete` with the same IDs to preview the cascade. Read the listed records and work files. Repeat the command with `--confirm <id>` to delete them. For an instance, repeat the instance ID. A target delete includes plans that use it as their current target. If a plan on another target retains it in history, delete that plan first or archive the target. An instance delete includes the runs and explorations on it. If open work or a lease holds a record, the reply names the hold and the command that can end it. Checkmate commits the database deletion before it removes marked record folders. If a folder remains after an interruption, `checkmate work recover` removes it. Unmarked folders stay in place.

### Edit, archive, and delete in the review UI

| Change                  | Review UI                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Save a plan revision    | Open the latest **Plan @revision** from the plan navigator. Press E to edit its fields, references, rules, gaps, and tests. |
| Edit a request          | Open a plan with no revision yet. Press E to edit its request and references.                                               |
| Edit references         | Open **References** in the record of the plan page. Save them there, or in the plan edit form.                              |
| Save a profile revision | Press E on the target page in **Settings › Targets**. Each part of the edit page saves on its own.                          |
| Edit an instance        | Edit its entries, environment, build, slots, and references on the target edit page.                                        |
| Edit a resource         | Edit its kind, ID, facts, and references under its instance. A new kind or ID renames it.                                   |
| Archive or delete       | Use the **Archive or delete** row of the plan page, or the buttons of a target or an instance.                              |
| Restore                 | Open **Archived** on the Plans page, or the archived lists in **Settings › Targets**.                                       |

A test has a body and ordered steps. Write the body as plain text, Given/When/Then, or a Markdown table. The UI shows it as Markdown. Give a step a target, an instance, and an account role when it does not use the run defaults. Target suggests the targets. Instance suggests the instances of the step target, or of the plan target when the step has none. Account role suggests the roles of the plan and of the form. Each field also accepts other text. Clear a field to remove the value. Give assertions to a step or to the whole test.

Each step shows on one line: its ID, the first line of its body, its environment, and its number of assertions. The step that has the focus opens. On a step line, → opens the step and ← closes it. In a step, Esc goes to the step line. Alt+↑ and Alt+↓ move a rule, a gap, a test, a step, or an assertion. A save keeps the new order. A run page shows the pinned target, instance, and build of each step, and names the step of each assertion.

A save shows its warnings and what it changed: an approval that does not carry over, reopened decisions, removed tests, and runs in progress that keep the earlier record. Open the new revision from the notice. When Checkmate refuses a change, the notice names the open work, the claim, or the lease that holds the record, with a link to it.

An archive shows an Undo notice. Press U to undo it. A delete first counts what it removes: revisions, approvals, events, work items by type, and folders. It lists the first work items with their type and subject. The ID field starts empty. Type the exact ID to delete the record.

The review UI shows each reference as written. It shows a link with its host and last path part. It names a Jira, Confluence, Notion, GitHub, or Linear link and shows the ticket key or the page title from the address. Checkmate does not fetch link targets. Open the link to read its contents.

### Review items and evidence

Use **Needs you** for open decisions and **All items** for the plan record. Findings can include suspected defects that need triage. A defect needs a fix and a retest. A gap records missing or unclear intent. A question from an exploration stays with that exploration and its answer can be tested in a follow-up. On the plan page, use Up and Down to change views or move through rows. Press Enter to open the focused view or row. Press Left to go back. Tab moves between regions. **Replicants** opens the latest exploration.

Press Space on a selectable item to select it. Press Shift+Up or Shift+Down to extend the selection. Use the number shown in the selection bar to act on the selected items or clear the selection.

Press Enter or Right on an evidence file row to open its preview. Press it again for the full view. In **Replicants**, a tile already shows the preview, so press Enter or Right once to open the full view. Press Left or Esc to return to the same file. Use Download to keep a copy. See [Evidence formats](design-system.md#evidence).

### The review UI in the Pi terminal

`/checkmate-tui` shows the review UI in the Pi terminal. It needs the interactive mode of Pi. The command starts the review UI server, or uses the server that runs. The terminal view reads the pages of that server and sends the same forms. Thus a decision in the terminal view writes the same records as a decision in the browser. The terminal view shows a change to a record without a reload.

Each control of a page has a keyboard path. `↑` and `↓` stop at each row, link, button, and field. On a row, `↓` goes through the controls of that row before the next row.

| Key                        | Action                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `↑` `↓`, or `J` `K`        | Move to the next or the previous item.                                                     |
| `Enter` or `→`             | Open the item, do the action, or edit the field. On a list field, open its list.           |
| `←` or `Esc`               | Go back, or close the panel. In a field, stop typing first.                                |
| `Tab` and `Shift+Tab`      | Move between the navigator, the list, and the panel.                                       |
| `1` to `9`                 | Choose a numbered answer. With a selection, do the numbered action of the selection bar.   |
| `Space`                    | Select the record. Set or clear a check box.                                               |
| `Shift+↑` `Shift+↓`        | Extend the selection.                                                                      |
| `[` and `]`                | Go to the previous or the next section.                                                    |
| `N` and `P`                | Open the next or the previous record.                                                      |
| `PgUp` `PgDn` `Home` `End` | Scroll the list.                                                                           |
| `/` or `Ctrl+K`            | Find a record. The last entry of the find panel sends the text to Checkmate as a question. |
| `F1` to `F10`              | Do the action of the function key bar.                                                     |
| `Ctrl+S`                   | Send or save the form. `Enter` sends the form from a one-line field.                       |
| `Ctrl+J`                   | Start a new line in a text area.                                                           |
| `Alt+↑` `Alt+↓`            | In an edit form, move the item up or down in its list.                                     |
| `Alt+Enter`                | In an edit form, add an item after the item where you are.                                 |
| `Alt+Delete`               | In an edit form, remove the item where you are.                                            |
| `U`                        | Undo the archive that the message names.                                                   |
| `T` and `X`                | Change the theme. Switch the screen effects on and off.                                    |
| `R`                        | Read the page again.                                                                       |
| `?`                        | Show the keys.                                                                             |
| `Q` or `Ctrl+C`            | Go back to Pi. The review UI server continues to run.                                      |

The terminal view uses the mouse. Press a row, a link, a button, a field, a function key, or an action of the selection bar. Turn the wheel to scroll the region below the pointer. While the terminal view has the mouse, hold `Shift` and drag to select text in most terminals.

A copy action shows the text and sends it to the clipboard of the terminal. The terminal must accept the OSC 52 clipboard sequence.

The terminal view saves the edit form of a plan, a target, an instance, and a resource. After a save, the message gives the warnings of the save. A delete asks you to type the name of the record.

A list field for a doll or an effort level reads the list of the host when you open it.

#### Evidence in the terminal view

An evidence row shows a small picture of an image. Press `Enter` on the row to open the file in the full screen.

| Key                 | Action                                                                  |
| ------------------- | ----------------------------------------------------------------------- |
| `+` and `-`         | Make the picture larger or smaller. `0` fits the picture to the screen. |
| `←` `↑` `↓` `→`     | Move a picture that is larger than the screen.                          |
| `Space`             | Play or stop a video.                                                   |
| `↑` `↓`, or `N` `P` | Show the previous or the next file.                                     |
| `W`                 | Wrap long lines of a text file.                                         |
| `D`                 | Show the address of the file, to open or download it in a browser.      |
| `Esc`               | Go back to the record.                                                  |

The terminal view draws a picture with four pixels in each character cell. Thus a picture has a low resolution: zoom in to read small text. A picture that is much taller than the screen opens at the width of the screen. Use `↑` `↓` or `PgUp` `PgDn` to move through it. Then use `N` and `P` to show the next or the previous file. The terminal view reads a PNG image itself. For a JPEG, a GIF, a WebP image, or a video, it uses `ffmpeg`. If `ffmpeg` is not on the `PATH`, the terminal view gives the address of the file. A video plays at 10 frames each second and has no sound.

The screen effects are scan lines, dark corners, a glow behind lit text, a short flicker, and a colour split in the logo. They need a terminal with 24-bit colour. A terminal with 256 colours gets the nearest colours. The Contrast theme and `FX:Off` apply as in the browser.

The terminal view has these limits:

- It does not use the image protocol of a terminal. A picture is made of block characters.
- It does not show an archive or a document file. It gives the address to open in a browser.
- It does not download a file. It gives the address.
- A field with suggestions shows no suggestions. Type the value.
- A step of a test stays open in an edit form.
- It does not reload an edit form when the record changes. Press `R` to read the page again.

## Add a project tool recipe

Put one JSON file in the project’s `.checkmate/recipes/` folder. Match the file name to the recipe name. Use the optional `usage` field for replicant notes. If present, give a non-empty list of Markdown lines. The built-in recipes include usage notes. Edit the file to update the recipe. Delete the file to remove it.

Run `checkmate recipe list --json` for built-in examples and for the `invalid` list with each file path and its validation problems. `checkmate recipe list` shows the same problems as text. Checkmate checks the files as it reads the catalog and refuses to use invalid recipes. Its refusal gives the file and what to edit. Built-in names are reserved. If custom names clash, Checkmate marks the later file invalid. Settings > Recipes shows the same catalog and reflects changes to the folder.

Saved targets and plans keep their records. Future recipe lookups use the current file by name. If you change entry points or capabilities, set up a target that fits the recipe. Review the plans that use changed observation or evidence values.

In `environment`, use literal values or the replicant placeholders `{session}` and `{workFolder}`. To pass an instance entry such as `inventory` to a tool, use a command argument. A reachability command can use `{inventory}` in its argument list if the recipe declares that entry.

Review and share recipes in Git as project code. With `detect: path`, Checkmate looks for the CLI recipe name or the MCP recipe’s `server.command` on PATH. A recipe can tell Checkmate to run a reachability command or start an MCP server. Setup reachability commands check that the instance responds. The target and its skills set what replicants may do. The host controls replicant tool permissions and file writes.

### Recipe example for the demo shop

Save this recipe as `.checkmate/recipes/curl.json`. Setup looks for `curl` on PATH and checks the shop URL.

```json
{
	"name": "curl",
	"capability": "shop-http",
	"kind": "cli",
	"purpose": "Read the demo shop over HTTP.",
	"detect": "path",
	"entryPoints": [{ "name": "shop-url", "kind": "url", "purpose": "Demo shop URL." }],
	"reachable": [{ "check": "command", "run": ["curl", "--fail", "--silent", "--output", "/dev/null", "{shop-url}"] }],
	"environment": {},
	"workspaceFolders": [],
	"observeFrom": { "shop_payload": "state" },
	"evidence": ["shop_response"]
}
```

With the shop running, register it with the recipe:

```sh
checkmate setup --target shop --entry shop-url=http://127.0.0.1:4173/health --operations read_catalog
```

## Agent tools

The Claude Code plugin serves Checkmate actions through its local MCP server. The Pi package registers the same actions as native tools. The host gives each tool its workspace and role. An action takes named arguments. Its result gives the recorded state or a refusal with reasons and a next action.

Pi explorers use host tools and MCP servers for context when started by the extension or review UI, or when the CLI caller omits `--allow`. Their Checkmate actions are disabled. The tool policy limits built-in edits and writes to each replicant's work folder. The review UI still asks about a call that its tool rules do not approve. Factory exploration with `--allow` and QA stage work use explicit tool sets.

| Work                        | Tools with the `checkmate_` prefix                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Inspect or correct a target | `list_targets`, `show_target`, `setup`, `replace_instance`                                                                |
| Plan and answer             | `open_plan`, `read_plan_request`, `save_plan`, `read_pending`, `revise_plan`, `edit_plan`, `answer_gap`                   |
| Explore                     | `start_test`, `test_status`, `pause_test`, `follow_test`, `next_tester_steps`, `tester_steps_started`, `tester_step_done` |
| Execute stored tests        | `begin_run`, `read_run`, `resume_run`, `record_check`, `close_test`, `record_finding`, `record_gap`                       |
| Request QA stage work       | `request_work`                                                                                                            |
| Review state                | `status`, `inbox`                                                                                                         |

The operator opens requests and requests QA stage work for independent QA workers and replicants. Only the assigned worker can save a plan or its revision, record a check, or close a test through a host tool. The built-in QA consumer closes a test whose worker recorded all observed checks. The finish of the `qa.execute` work records the final run outcome. After a plan gap answer, request `qa.revise` unless the `reviseAfterAnswer` link already requested it. A question from exploration is recorded for follow-up testing. Give the person's exact answer.

Use the returned target, plan, and instance IDs for subsequent actions. To correct a web target, use setup with the `correct` field. To replace an instance, supply its complete entry values. A target correction applies to a plan before its first stored run. The first run pins the corrected profile. An exploration or run uses the replacement instance's URL in place of a superseded URL from that instance's history. Previously recorded runs retain their pinned profile and instance.

For a structured check, give only the observed item, for example `"400"` for HTTP status. Give `absent: true` after a successful read when the item is missing. Put the response and request details in `evidence: [{text, kind}]`. To attach a file, use `[{file, kind}]` with a fresh file from the run evidence directory. A successful call consumes the file. An incomplete test closed as an operational error keeps its observations without requiring a defect finding. A completed replicant step can report a product defect. Give a step failure only for an agent or host failure.

For a presence or absence check, attach the action output verbatim. Checkmate compares the observation with the text attachments from that check. It searches for the named text without regard to case and at word boundaries. A contradiction makes the check inconclusive. The run shows the reason and retains the observation and evidence. An inconclusive check does not create a defect finding. A check with only non-text attachments keeps the result of its comparison with the expected value.

The CLI still serves scripts, factory stages, review UI chat, exports, permanent runs, approvals, permissions, and recovery operations. Checkmate's CLI and host tools validate supported actions with the same [action schemas](../plugin/contracts/actions.schema.json). Factory grants and target credentials stay with the host.

## Plans and contracts

A plan revision contains requirements, tests, and gaps. Write each test scenario in `body`. Use prose, Given/When/Then, or a Markdown table. Use `steps` for ordered actions with their own context or assertions. A test with no steps runs on the run defaults.

A step has an ID, a body, and optional `target`, `instance`, `accountRole` and `assertions`. Use a target ID or target revision as the target selector. Use an instance ID as the instance selector. Give `accountRole` as an object with a `label` and an optional `kind`. The default kind is `account`. The first step that uses a label selects its pool. Later steps use the same resource for that label. Give each assertion a unique ID within the test. Record an assertion with that ID, whether it belongs to a step or to the whole test.

Run start resolves the selected profiles and instances and checks the named build. It gives the reason when a selected environment is archived or unavailable. The execution lease queues on each required instance before it takes anything. It grants every slot and account role in one write when all are available. The brief maps each role to the resource it holds. The host provides credentials. Close each step with `checkmate run close <runId> <testId> --step <stepId>`, including steps with no assertions. Record each assertion and step outcome immediately. If a tool blocks a step, use `--step <stepId> --outcome error` and attach the tool message as evidence. Run the remaining steps that you can check. Close the test to mark the remaining open steps as `not_run`. Earlier assertions keep their verdicts. Run reports and JUnit show each step status. Results and the evidence index give the resolved environment without its entry values. Edit steps by ID with `tests.<testId>.steps`. Use null to clear a step’s optional target, instance, account role or assertions. Set `tests.<testId>.stepsOrder` with all remaining step IDs to reorder them. Set `assertionsOrder` in a test or step patch to reorder its assertions. Give every remaining assertion ID once.

Use `contains:TEXT` when the action output must include a value, or `absent:TEXT` when it must exclude one. For example, use `absent:NUT-2` to check that the output excludes that SKU. Plan save refuses prose expectations such as `NUT-2 absent` and `NUT-2 present`.

Use the JSON Schemas as the contract:

- [Plan request](../plugin/contracts/plan-request.schema.json): the objective, the sources, and the optional `mode` and `build`.
- [Plan candidate](../plugin/contracts/plan-candidate.schema.json): fields that a QA worker can save.
- [Plan](../plugin/contracts/plan.schema.json): stored revisions and computed fields.
- [Target profile](../plugin/contracts/profile.schema.json) and [instance](../plugin/contracts/instance.schema.json).
- [Run result](../plugin/contracts/result.schema.json), [finding](../plugin/contracts/finding.schema.json), and [gap](../plugin/contracts/gap.schema.json).
- [Journal entries](../plugin/contracts/journal-entry.schema.json). Checkmate validates each entry before it adds the build from the exploration.
- [Extracted rules](../plugin/contracts/worker-rule.schema.json) and [verification results](../plugin/contracts/verification.schema.json). Checkmate records valid items and reports refused items by index. It assigns rule IDs.

An instance can declare which build it serves. A run or exploration can start on that instance only for that build. A Factory delivery can redeploy an instance to a new build. The instance then serves the build of its latest redeploy. `target instance list` and `target show` give the build that the instance serves now in `build`, and the builds that it served before in `earlierBuilds`, oldest first.

Setup and testing commands validate input shapes before they change records or contact the application. The CLI, review forms, and host actions use the same contracts for those inputs. Run checks and test closings use the action contract before they record evidence or outcomes.

A QA worker saves only the candidate fields. Checkmate calculates readiness, coverage, decisions, and revision digests. Do not write those derived values into a candidate. The schemas are authoritative when an example differs.

## Plan modes

A plan has a mode. The mode says how QA gets its rules and tests. Both routes use the intent loop for gaps and the build loop for defects.

- **Explore now** (`exploratory`) is the default. A swarm of replicants tests the build. The first exploration creates a revision. Later explorations add tests for rules with verdicts. The Oracle can promote the tests when the rules are clean.
- **Plan after the build** (`plan`) uses `qa.plan` to write the rules and tests after the first build. Run those tests as soon as the plan is ready. To use `run permanent`, the Oracle must promote an accepted passing run.

The word "mode" has two meanings. The mode of a plan says how a plan gets its rules. `checkmate test --mode <auto|exploratory|regression>` and the mode of an exploration say how one exploration runs. Both modes of a plan can run exploratory and regression explorations.

`plan open --mode <exploratory|plan>` and the **Mode** field of the **New change** form store the mode in the plan request. `--build <build>` stores the build that the plan waits for. An absent mode means `exploratory`. `checkmate test` always opens a plan in exploratory mode. It stores its `--build` in the request only when you give `--build`. The reply of `plan open` and `plan request` shows the mode. `plan request` also shows `modes`: the mode of the request and each decision.

The oracle changes the mode:

```sh
checkmate plan mode <planId> <exploratory|plan> --rationale "<why>"
```

- Each change writes one row in `plan_modes` with the rationale and the actor. The reply gives `mode`, `previous`, and `recorded`.
- A command that names the current mode records nothing. It replies `recorded: false`.
- `plan mode` is guarded, as `plan promote` is. The operator or the chat assistant can run it.
- Checkmate refuses `plan mode` while the plan has open QA work, requested or claimed: `Plan <planId> has open QA work <workId> (<type>). The mode cannot change while it is open.` Wait for the work, or stop it with `checkmate work cancel <workId> --reason "<why>"`. Checkmate also refuses it while an exploration of the plan runs. Wait for the exploration, or stop it with `checkmate explore stop`.

A plan in plan mode with no revision takes only `qa.plan`. Checkmate refuses the start of an exploration and of a follow-up, and a `harvest` or `explore findings`: `Plan <planId> is in plan mode and has no plan yet. QA writes it first.` The hint names `checkmate qa plan <planId>`, or the mode change. The journal entries of an exploration that `explore open` opened stay. The `qa.plan` worker uses `explore open` and `explore log` to record a defect that it sees in the running build.

What the mode decides:

| Decision                            | `exploratory`                                                                                              | `plan`                                                                                                          |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Status of a plan with no revision   | `ready_to_test`: a test can start.                                                                         | `needs_plan`: QA writes the plan.                                                                               |
| `qa plan`                           | Refused.                                                                                                   | Allowed.                                                                                                        |
| Exploration with no revision        | Allowed.                                                                                                   | Refused. QA writes the plan first. `explore open` and `explore log` stay allowed.                               |
| Promotion gate                      | Clean rules. `--run` is refused.                                                                           | Run gate. `--run` is required.                                                                                  |
| Plan edit after an exploration      | Revision 1 when the plan has none. Later, a test for each rule with a verdict, until the plan is promoted. | Revision 1 when the plan has none. No later edit.                                                               |
| `checkmate test` with `--mode auto` | `exploratory` while the plan is not promoted. After promotion, as in `plan`.                               | `regression` when the plan has an exploration, a finished run, or ready tests on the build. Else `exploratory`. |

### The first-build wait

A plan in plan mode waits for its first build. An exploratory plan waits only when its request names a build and the target profile has `startup.waitForBuild: true`. The default of `startup.waitForBuild` is `false`. No flag sets it: give it in the profile JSON of `checkmate target save`. The wait applies while the plan has no revision and no exploration.

- With a build in the request, the wait ends when an active instance of the target serves that build.
- With no build in the request, the wait ends when the target has an active instance.

While the plan waits, its state is `needs_build` and it waits on the factory. The `qa plan` request, `explore open`, the start of an exploration, and the start of a follow-up are refused with the reason, for example `Plan checkout waits for build b7. No active instance of shop serves it.`

Checkmate does not request the build by itself. The hint and the `next` lines of the status give two ways to end the wait:

1. Request the build from Factory: `checkmate factory build <planId>`. See [Factory work](#factory-work). While the `factory.build` work is open, the reason adds `Factory work <workId> (factory.build) is <state>.`, and the first `next` line is `checkmate work show <workId>`. The JSON status of the wait gives the open work in `work`: `workId`, `state`, `consumer` (the consumer of a live claim, else null), and `route`.
2. Register the build by hand: `Or register the build by hand: checkmate target instance add <targetId> <name> --entry <entry>=<URL of build> --build <build>`.

The wait ends by the same rule for both ways: an active instance serves the build. The finish of `factory.build` records that instance, or the redeploy of an active instance to the build.

## Status and decisions

`checkmate status <planId>` names the state, the owner, the blockers, and suggested `next` commands. Read the reasons and current record before acting. The `next` command is a hint with placeholders; replace each placeholder with the current value.

Common states:

| State               | Owner   | Meaning                                                                                                                                                                                                                                                               |
| ------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `needs_build`       | factory | The plan waits for its first build. The `next` lines name the open `factory.build` work, or `checkmate factory build <planId>`, and the command that registers the build by hand.                                                                                     |
| `needs_plan`        | QA      | A plan in plan mode has no plan yet. Request `qa plan`.                                                                                                                                                                                                               |
| `ready_to_test`     | QA      | A plan can start its first test or exploration. For an exploratory plan with an exploration, the rules are not clean: `why` gives the reasons. An open question that does not block testing is one of the reasons.                                                    |
| `ready_to_promote`  | oracle  | The rules of an exploratory plan are clean on the latest build.                                                                                                                                                                                                       |
| `needs_answers`     | oracle  | A blocking gap or run gap is open.                                                                                                                                                                                                                                    |
| `needs_revision`    | QA      | An oracle answer needs a new plan revision. Request `qa revise`.                                                                                                                                                                                                      |
| `needs_approval`    | oracle  | The latest revision needs approval.                                                                                                                                                                                                                                   |
| `ready_to_run`      | QA      | A test can start.                                                                                                                                                                                                                                                     |
| `run_in_progress`   | QA      | A run is started.                                                                                                                                                                                                                                                     |
| `defects_open`      | factory | QA recorded a defect that needs a fix. A defect of a run, also of a findings run, stays open until a retest run closes it. The `next` lines name `checkmate factory fix <planId>`. For an open claim, they also name `checkmate claim handoff <planId> <claimId...>`. |
| `needs_retest`      | QA      | A ready test needs a current result. Or a testable Factory delivery covers each open defect: each reason names the build, the instance, the defects, and the work, and each `next` line retests on them.                                                              |
| `awaits_acceptance` | oracle  | QA finished; the result needs a decision.                                                                                                                                                                                                                             |
| `accepted`          | none    | The oracle accepted the required results.                                                                                                                                                                                                                             |
| `passed`            | none    | An exploratory plan: the current revision is promoted, or each current rule passed on the latest build.                                                                                                                                                               |

The owner is `waitsOn` in the status: `oracle`, `qa`, `factory`, or `none`. QA owns the rules, the tests, the observations, and the evidence, so `needs_plan` and `needs_revision` wait on `qa`. `checkmate plan list --waits-on <oracle|qa|factory|none>` lists the plans of one owner.

For a pipeline, read the exit code, not only the text. The exit-code table for each command is in [Factory workflows](factory.md#exit-codes-for-a-pipeline). `checkmate status <planId>` exits 0 by default, also when the plan waits on the oracle. Add `--fail-on-blocked` to exit with code 3 when an open blocking gap exists or `waitsOn=oracle`. Code 1 means a rejected or failed command. Code 0 means completed or `needs_decision`. A pipeline that needs the decision state must use `--fail-on-blocked` or read the `waitsOn` line.

A command can return `needs_decision` when a person must decide or provide input. Read each `reason:` line. It is not the same as a command failure. A `rejected` response lists a gate or validation reason. Correct that reason before retrying.

An answer is pending until `qa.revise` applies it. Approval applies to one revision. A result decision applies to one recorded run. Acceptance means the record is correct; it does not mean that every test passed or that Checkmate released the application.

## Run recovery

A stopped process does not complete its run. Checkmate keeps the record and any evidence already written. Read the open tests before resuming:

```sh
checkmate run show <runId>
checkmate run resume <runId>
```

Resume checks the current instance, profile, and gate. It lists the open tests and their same-run prerequisites for replay in a new attempt. Those tests use the new attempt marker for their environment. Other closed tests keep their results. `run begin` and `run resume` also print a `rejection` line for each open rejection that covers a test of the run, with the reason of the oracle. A permanent run has none. It does not run test actions. If you cannot safely continue a test that may have changed the application, close it as `error` and explain why. Read [Local human-oracle QA](local-qa.md#review-a-result-and-retry) for the full procedure.

## Promotion and permanent runs

`plan promote` records an explicit oracle decision. It is guarded: The operator or the chat assistant can run it. Checkmate reads the mode of the plan inside the write of the promotion. The mode selects one gate:

```sh
checkmate plan promote <planId@revision> --build <build> --rationale "<why>"              # exploratory
checkmate plan promote <planId@revision> --run <runId> --build <build> --rationale "<why>" # plan
```

In plan mode, you can run the written tests before promotion with `run begin`. To create the snapshot that `run permanent` uses, promote an accepted run. In this mode, `--run` is required (`Name the run with --run <runId>.`). The run gate requires a completed, accepted, passing run of the latest plan revision on the latest recorded build, with evidence for every assertion. Every rule must have a test, every test must pass in that one run, and no gap, question, or claim can remain open.

In exploratory mode, `--run` is refused: `Plan <planId> is in exploratory mode. Its promotion uses the clean-rules gate and names no run.` The promotion requires the latest revision, the latest build of the plan (of its latest exploration or run), and clean rules on the build. When the rules are not clean, Checkmate refuses with `The rules of <planId> are not clean on build <build>.` and the reasons.

The clean-rules gate gives each reason that applies, in this order:

1. `No exploration of <planId> ran on build <build>.` The gate stops here.
2. `Exploration <id> on build <build> is <state>.` The latest exploration on the build is not `completed`.
3. `Claim <id> is <state>: <title>` for each open claim of the plan.
4. `Question <id> is open: <question>` for each question of the plan with no answer. This includes a question of an exploration that did not complete. When the status does not list the question, the reason also gives the `gap answer` command.
5. `Answer <answerId> to <questionId> is not tested on build <build>.` for each answer of the plan that no exploration tested on the build. An answer is tested on the build when a completed exploration on the build had it in its known answers and started replicants, or a completed follow-up of an exploration on the build used it. A new exploration on the build gets the answers of the plan in its known answers.
6. `Run <runId> has an open defect <findingId>: <title>. Retest it on a build with the fix.` for each open defect of a run of the plan. A findings run is a run like the others. The `next` line of the status gives the retest command.
7. `Run <runId> is started.` for each started run of the plan.
8. `Plan <planId> has no revision.` The gate skips reasons 9 to 13.
9. `Revision <planId>@<n> waits for approval.` or `Revision <planId>@<n> is rejected.` when the target requires plan approval.
10. `Gap <id> is open: <question>` for each open gap of the plan and each gap of a run that the plan did not adopt. `Gap <id> has a pending <kind> decision.` for each answer that waits for `qa.revise`.
11. `Plan <planId> has no rules.`
12. `Rule <id> has no test.` for each rule with no test in the latest revision. `Test <id> is not ready.` for each test that is not ready or has no assertion.
13. For each rule, the verdicts of the criterion entries on the build: `Rule <id> has a wrong verdict on build <build>.`, `Rule <id> has no verdict on build <build>.`, `Rule <id> changed after build <build> was explored. No exploration tested its current text.`, or `The verdict of rule <id> on build <build> has no evidence.` The evidence of a verdict is the `saw` text of its criterion entry.

A verdict counts only for the text of the rule that the exploration tested. When Checkmate logs a criterion entry with a rule, it sets `ruleSha256`: the digest of the text of that rule in the charter of the exploration. A caller cannot set it. The gate counts a verdict only when its `ruleSha256` is the digest of the current text of the rule. A rule can change during an exploration. Then the entries of that exploration have the digest of the earlier text. The basis of the promotion keeps `ruleSha256` with each verdict.

`checkmate status` uses the same gate. For an exploratory plan with an exploration, the JSON status has `clean`: `build`, `explorationId`, `clean`, and `reasons`. The text status prints a `mode` line and one `not clean` line for each reason.

A repeat of a promotion with the same decision records nothing and replies `recorded: false`. A promotion of the same source revision with another run, exploration, build, or rationale is refused.

`checkmate plan promotions <planId>` lists the promotions. Each one has `basis`: `run` or `exploration`. A promotion with the basis `run` gives `runId` and `resultSha256`. A promotion with the basis `exploration` gives `explorationId` and `rulesSha256`, the digest of the rules, their tests, and their verdicts at the promotion. `accepted` is the current acceptance of the source result. It is always `true` for the basis `exploration`.

The promotion creates an immutable test snapshot. Later plan edits do not change it. `run permanent` requires an explicit `--build` and uses the most recent promotion by source revision if it remains valid. Use `--promotion` to require that exact snapshot. It starts no exploration and accepts no discovery findings. Checkmate refuses a wrong, stale, empty, rejected, or withdrawn promotion; it does not fall back to an older snapshot. For the basis `exploration`, the exploration must belong to the plan and have the build of the promotion. No result acceptance applies.

See [Factory workflows](factory.md) for the complete paths and the ownership rules.

## Work

A work is one unit that Checkmate hands to a service. Its type names the service, for example `qa.explore`. The [work envelope](../plugin/contracts/work.schema.json) does not change after the request. Checkmate requests oracle work itself. The exploration commands and the `qa` commands request QA work. The `factory` commands and `claim handoff` request Factory work. A lease grant requests `factory.prepare`, and the recovery requests `factory.cleanup`. See [Factory work](#factory-work). The commands below read and handle work that exists.

```sh
checkmate work list [--open] [--service <qa|factory|oracle|assistant>] [--subject <id>]
checkmate work show <workId>
checkmate work next [--service <service>] [--type <type>]... [--wait <seconds>]
checkmate work claim <workId> --consumer <name> [--kind <builtin|external|human|session>] [--seconds <n>]
checkmate work report [--token <token>] --seq <n> [--items]
checkmate work finish [--token <token>] [--reply]
checkmate work fail [--token <token>] --cause <cause> --reason <text> [--reason <text>]
checkmate work wait <workId> [--timeout <seconds>]
checkmate work cancel <workId> --reason <text>
checkmate work unfence <workId> --reason <text>
checkmate work recover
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

`work next` does not claim. `work claim` gives a claim token once. Keep the token. Checkmate stores only its SHA-256 digest. The operation log does not get the token. A claim expires after `--seconds`. The default is the claim time of the route of the service, or 120 seconds. A claim of the kind `human` has another default: 8 hours, or `claimSeconds` of the service when the effective route of the work type is `human`. Each accepted `work report` renews it. Give a higher `--seq` for each report. Checkmate ignores each `--seq` at or below the highest accepted sequence of that claim. `--items` reads a JSON array of progress items on standard input. One report is one progress event. A report without items renews the claim. A `process` item needs a built-in consumer.

`work finish` runs the completion check of the work type. `--reply` reads the JSON reply on standard input. A check that fails returns `rejected` with reasons. The claim stays open, so repair and finish again. A repeated finish with the same token returns the stored reply. A finish with an old token is refused.

`work wait` waits for the end of a work. It reads the work every 500 ms until the work ends, its runner is stranded, or `--timeout` passes. At the end of the work, the wait stores an expiry that only the clock knows, and ends the processes of the claims of the work. So a wait also ends them when their runner is gone. The default is 3600 seconds, the maximum is 86400. The reply gives `workId`, `type`, `subject`, `state`, and the usage that the consumer reported in its progress: `observedModels`, `costUsd`, `costPartial`, and `modelFallback`.

| State of the work          | Status              | Reasons and data                                                                     | Exit code |
| -------------------------- | ------------------- | ------------------------------------------------------------------------------------ | --------- |
| `result`                   | `completed`         | The `completed` detail of the work. This can include `unchecked` checks and reasons. | 0         |
| `failed`, cause `deadline` | `interrupted`       | The reasons of the failure. `cause` in the data.                                     | 1         |
| `failed`, other cause      | `operational_error` | The reasons of the failure. `cause` in the data.                                     | 1         |
| `cancelled`                | `interrupted`       | Who cancelled the work, and the reason.                                              | 1         |
| `expired`                  | `interrupted`       | The claim that ended with no result, or no claim.                                    | 1         |
| Open, runner stranded      | `operational_error` | The runner stopped before it claimed. The hint is `Run checkmate work run <workId>.` | 1         |
| Open at the time limit     | `running`           | The hint is `Run checkmate work wait <workId> again.`                                | 0         |

The `work report`, `work finish`, `work fail`, `lease request`, and `lease release` commands take the token from `--token` or `CHECKMATE_WORK`. If you supply both, use the same token. Set `CHECKMATE_WORK` to the token when a consumer writes records under its claim. This applies to the commands of the plugin CLI and to the action tools. Each of these write commands then records the work ID in its operation. A token that is not live refuses the write before it changes a record. Checkmate checks the claim again inside the transaction of each write. The built-in QA consumer gives its token to each worker that it starts in `CHECKMATE_WORK`.

Mutating work and lease commands settle pending requeues and expiries. An explicit-token action checks its claim before it can settle unrelated work. A read shows the derived state. `work wait` can store the expiry at the end of the wait.

### Work over HTTP

An external system can take work through the UI server while `checkmate ui` runs. Send each call as `POST /api/actions/<action>` to the URL that `checkmate ui` printed. The body is the JSON input of the action. The reply has HTTP status 200. For `next_work` and `claim_work`, the result fields are at the top level, as in CLI JSON. Read `work` from the next reply and `token` from the claim reply. The other HTTP actions put their result fields under `data`.

| Action             | Input                                                      |
| ------------------ | ---------------------------------------------------------- |
| `next_work`        | `service`, `types`. Add `?wait=<0-60>` to wait for a work. |
| `claim_work`       | `workId`, `consumer` (the route name), `claimSeconds`.     |
| `report_work`      | `token`, `seq`, `items`.                                   |
| `finish_work`      | `token`, `reply`.                                          |
| `fail_work`        | `token`, `cause`, `reasons`.                               |
| `lease_resource`   | `token`.                                                   |
| `release_resource` | `token`.                                                   |

Each call needs `Authorization: Bearer <route token>` and no `Origin` header. Each external route of the `services` setting has one token in `.checkmate/routes/<key>.token`. The key is the entry of the route in the setting: a service, for example `qa`, or a work type, for example `qa.execute`. Two routes with the same name have two tokens. A save of the `services` setting makes the token file of each new external route. When the save gives a route key to another external name, or takes the key away from an external consumer, Checkmate deletes the old token and writes a new one. The old token then stops working. A save that cannot write a token file says so: the reply has the reason, and Settings > Services shows it. The other routes keep their tokens. `checkmate ui` also makes each missing token file when it starts. Give the token to the external system. Add `.checkmate/routes/` to `.gitignore`.

A token file must have mode 0600. Checkmate does not use a token from a file that the group or others can read or write. It writes a new token to a new file with mode 0600 and replaces the old file. Give the new token to the external system.

A route token sees and claims only the work that its route owns. Checkmate compares the authenticated route name and key inside the transaction of each write, after it gets the write lock. If the route loses the work while prepare runs, the old route receives no grant. A claim records the route name as the consumer, the kind `external`, and the actor `<service>:<name>`, for example `qa:ci-runner`. The claim token in `report_work`, `finish_work`, `fail_work`, `lease_resource`, and `release_resource` works as it does in the CLI.

| HTTP status | Meaning                                                              |
| ----------- | -------------------------------------------------------------------- |
| 200         | The reply of the action. Read its `status`.                          |
| 403         | The call has no valid route token, or it has an `Origin` header.     |
| 404         | HTTP does not serve this action.                                     |
| 500         | Checkmate could not read the route tokens. The text gives the cause. |

[`test/e2e/http-consumer.mjs`](../test/e2e/http-consumer.mjs) is a sample consumer.

### Work in the review UI

A person can take QA and Factory work in the review UI. Activity lists the open work first. Open a work to see its page at `/work/<workId>`. The page shows the state, the route, the claim, the input, and the events of the work.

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
| `external` | Nothing. The external system polls and claims. Its route needs a `name`.                       |
| `human`    | Nothing. A person takes the work.                                                              |

- A work type route wins over the route of its service. The defaults are QA `builtin`, Factory `human`, and Oracle `human`.
- Factory has no built-in agent. `services save` refuses a `builtin` route for `factory` or for a Factory work type: `Factory has no built-in agent in this version. Route <where> to an external consumer or to a person.` A stored setting can be older than this rule, so each Factory request also refuses a built-in route inside its write.
- `oracle.approve` and `oracle.accept` are guarded. The route of the oracle does not apply to them. They stay with a person until you give each of them a work type route. A person can always decide them. A claim of another kind decides them only when the route of that type names its kind.
- `plan promote` and `plan mode` are guarded and have no route. The operator or the chat assistant can run them.
- A built-in oracle route needs `"confirmed": "ai-oracle"`. With a built-in AI oracle, the rule that target content cannot authorize a change has no guard. The agent that reads the target also decides.
- `assistant.turn` has no route. Checkmate refuses a route for it.
- A person can take unclaimed QA or Factory work. Oracle decisions use their own commands and forms. A host session starts when a test explicitly uses `--session`.
- `claimSeconds` of a service route is the default claim time of its work. `harness` of a built-in route is `claude` or `pi`. Without it, the runner uses the coding harness of the workspace. The host keeps the models, the credentials, and the permissions.

The runner claims the work as `<service>:<harness>`, for example `qa:claude`, with the kind `builtin`. Checkmate checks the route again inside the write of the claim. A claim with the kind `builtin` needs a built-in route. The runner gives the claim token to the built-in consumer of the work type in `CHECKMATE_WORK`, and an abort signal. The signal stops the consumer when the claim is no longer live, for example after a cancel or an expiry. The runner ends 10 seconds later. A work type that has no built-in consumer in this version fails with the cause `agent_unavailable`. The runner writes its output to `.checkmate/tmp/work-<workId>.log`.

Checkmate starts at most one runner for each attempt of a work. It marks the attempt in `.checkmate/runtime/runners/` and starts `checkmate work run <workId> --attempt <n>`. That runner claims only the attempt it was started for. Checkmate starts runners after a request, after each write command of `work`, and every second while the review UI runs. The review UI also records the pending requeues and expiries every second. The runner checks its claim on a read-only store.

- A runner that cannot start leaves the attempt unmarked and the work `requested`. The reply of the request says so in `runner`. The next start tries again.
- A runner that starts but stops before it claims leaves its attempt marked. Checkmate does not start that attempt again. `work list` and `work show` show the runner as `stranded`, Settings > Services shows a notice, and the review UI writes it to its log. Run `checkmate work run <workId>` to take the work. When a claim of a later attempt expires, Checkmate starts a runner for the next attempt as usual.

`assistant.turn` has no route. Core runs it. See [Chat turns](#chat-turns).

`next` holds the links that request the next work automatically. Each link is off by default. A link that is on requests work in the write of its trigger, with nobody asking. When the route of that work is the built-in agent, the link starts paid agent work.

| Link                    | Trigger                                                                      | Requests                                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `reviseAfterAnswer`     | `gap answer` of a gap of the plan.                                           | `qa.revise` of the plan.                                                                                                                      |
| `fixAfterAcceptedClaim` | The first `claim accept` of a claim.                                         | `factory.fix` of that claim.                                                                                                                  |
| `retestAfterBuild`      | The result of `factory.fix`.                                                 | For its claims, a `qa.explore` on the delivered build and instance. For each of its runs, a retest run `<run>-retest-N` and its `qa.execute`. |
| `planAfterBuild`        | The result of `factory.build` of a plan in plan mode that has no revision.   | `qa.plan` of the plan on the delivered build and instance.                                                                                    |
| `exploreAgain`          | The result of `qa.explore` of an exploratory plan whose rules are not clean. | The next `qa.explore` on the same build and instance, until the plan has `maxExplorations` explorations on that build.                        |

- A link requests through the same checks as a person. Its actor is `checkmate:link:<name>`. The cause of the work is the trigger work.
- A repeated trigger write requests nothing more. If unapplied answers remain when a revise finishes, fails, is cancelled, or expires, the enabled link requests one more revise. A newer answer can trigger a further request.
- When a check refuses, the link requests nothing and records the reason. The trigger write still succeeds. The plan page lists the links of the plan with their reasons.
- `work show` gives `link` for a work that a link requested. The work page shows "Requested by a link".
- A link never decides for the oracle. It only requests work.

### Chat turns

The assistant runs operator commands directly. Each write checks the live turn claim and records the turn work ID. A consumer token permits only the writes of its work type on its own work. A process with no token acts as the operator, also if it drops a token for a claim.

Each message in Chats is one `assistant.turn` work. The message and its work are one write. The subject of the work is the chat ID, and its dedupe key is `assistant.turn:<requestId>`. The work has one attempt and no deadline. `checkmate work show <workId>` and `checkmate work wait <workId>` give the answer.

- The review UI starts the runner of the turn after the message. The runner claims the turn as `assistant:<harness>`.
- At most 3 turns run at one time. A chat runs one turn at a time, in order. A turn runs while its claim has no stored end, also after its claim time, and while a process of its claim is left. The claim write checks this rule.
- A waiting turn starts only while the review UI runs. A command of the CLI does not start a turn, and `work next` does not offer one. With the review UI closed, a waiting turn waits with no deadline. To start it, start the review UI, or run `checkmate work run <workId>`.
- The state of a turn comes from its work: `requested` is waiting, `claimed` is running, `result` is answered, `failed` is failed, `cancelled` is stopped, and `expired` is interrupted. A claimed turn has a claim time: when it expires, the turn is interrupted. Checkmate does not run a turn again.
- Stop cancels the work of the turn. A turn continues when the review UI stops.
- A person cannot take or claim a turn.

The chat lists the recorded changes under “Saved this turn.”

### Oracle work

Each of these five waits on the oracle is one `oracle.*` work. Other waits stay as they are: a paused session test, a QA request, and a setup request are not oracle work.

| Type             | Subject                           | Input fields                          | Decision commands                |
| ---------------- | --------------------------------- | ------------------------------------- | -------------------------------- |
| `oracle.answer`  | plan ID                           | `planId`, `gapId`                     | `gap answer`                     |
| `oracle.approve` | plan ID                           | `planId`, `revision`, `sha256`        | `plan approve`, `plan reject`    |
| `oracle.accept`  | run ID                            | `runId`, `planId`, `sha256`           | `result accept`, `result reject` |
| `oracle.triage`  | plan ID                           | `planId`, `claimId`                   | `claim accept`, `claim reject`   |
| `oracle.permit`  | exploration ID or chat message ID | `askerId`, `requestId`, `who`, `tool` | `explore permit`                 |

Checkmate requests the work in the transaction of the record that creates the wait. A decision command finishes the work in its own operation. The same decision in the review UI also finishes it. A decision with no claim token takes the work as a person. If a consumer holds a live claim, the decision takes the work over, and the old token stops working. A consumer that holds the claim sets `CHECKMATE_WORK` to its token and runs the decision command. `work finish` alone is refused and names the decision command.

The claim token of an oracle work decides only the wait of that work. Each decision command checks this inside its write, before it records the decision. The check does not depend on the state of the other work: a decision on another wait under that token is refused when the other work is open, failed, expired, or missing, and nothing is written. The operator and the chat assistant can decide any Oracle wait. A QA or Factory token cannot decide an Oracle wait.

A wait that ends with no decision cancels its work. When a work is cancelled and its wait is still open, the next write requests a new work. Failed or expired work stays with the wait until its route changes or the wait ends. A change to the route requests fresh work for a still-open wait. A person can also decide it with the same decision command or in the review UI. When that wait ends, Checkmate adds the event `wait_ended` to the failed or expired work. If the same wait opens again later, it is a new wait and gets new work. The key of `oracle.approve` includes the SHA-256 digest of the plan revision, so a plan that changes gets new approval work. `oracle.permit` has the deadline of the held permission request, 590 seconds by default. The hold and the work end at the same time. A permission Stop also stops the replicant or cancels the exploration or chat turn in the decision write.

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

### Exploration work

Each exploration is work, also a test in a Claude Code session (`--session`). See [The session consumer](#the-session-consumer).

| Type         | Requested by                                                                               | Input                                                                                                                          | Completion check                                                                       |
| ------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `qa.explore` | `explore start`, `test`, the `start_test` tool, and a test that you start in the review UI | [`work-qa-explore`](../plugin/contracts/work-qa-explore.schema.json): `explorationId`, `build`, `instance`, `level`, `testers` | See the rules and journal checks below.                                                |
| `qa.follow`  | `explore follow`, the `follow_test` tool, and a follow-up that you start in the review UI  | [`work-qa-follow`](../plugin/contracts/work-qa-follow.schema.json): `explorationId`, `answers`                                 | The follow-up recorded a journal entry under this work, or the reply gives a `reason`. |

The reply of these commands gives `workId`. The status of an exploration gives the `workId` of its latest work. The dedupe key of `qa.explore` is the plan and the build. The dedupe key of `qa.follow` is the exploration. When an open work has the same key, the command starts nothing. It returns that exploration and its work with `recorded: false`. The review UI then shows that the test is in progress.

One test of a plan runs at a time. The tests of a plan use the same target instance and the same tool folders. A start of a test and a start of a follow-up are refused while a test or a follow-up of the plan has open work. Wait for the work, or cancel it. Tests of different plans can run on one instance at the same time. The [leases](#leases) of the instance decide how many.

When a plan has a readable source and has no rules, derive them before finishing `qa.explore`. If you cannot save them, give `rulesReason` in the finish reply. A plan with no readable source can finish with no rules. The next built-in test of the plan then derives the rules. The completion check of `qa.explore` and of `qa.follow` needs one journal entry under the work, or `reason` in the reply. An entry that another work or no work logged does not count. The check of `qa.follow` does not need one entry for each answer.

The route of the work type decides the consumer: a work type route for `qa.explore` or `qa.follow`, else the route of the QA service. `claimSeconds` of the QA service route decides the claim time.

- With a built-in route, the command starts the common runner, `checkmate work run <workId>`, after it records the request. The reply gives the result in `runner`. The runner is the supervisor of the exploration. It claims the work as `qa:<harness>` with the kind `builtin`. Its claim lasts `claimSeconds` of the QA service route, 120 seconds by default.
- With any other route, Checkmate starts no runner. The command needs no Claude Code and no Pi on this computer, and it does not check tool rules or host arguments. This is also true for `test` on a new plan. The exploration is `starting` until a consumer claims the work. Then it is `testing`. The `next` line of the reply is `checkmate work show <workId>`, and `path` is `consumer`.

#### The start context of the runner

The command that requests the work also starts its runner. It takes the right to start the runner inside the transaction of the request. No other process, such as the review UI or another work command, can start that runner. Thus the runner has the environment of the requester: the same `PATH` and host configuration that the request checked. The credentials stay with the host. When the requester stops before it starts the runner, the work is stranded. Run `checkmate work run <workId>` in the environment that you want.

#### The harness

The harness of an exploration is fixed at the request. When the built-in QA route names a `harness`, the exploration uses it. Without it, the harness is `CHECKMATE_HARNESS` of the requester, and then the coding harness of the workspace. The claim and the progress name the harness of the stored start, also when the route changes after the request. A follow-up resumes the sessions of the exploration, so it always runs on the harness of the exploration. A `harness` on a `qa.follow` route does not change this.

#### The session consumer

A test in a Claude Code session (`--session`) requests `qa.explore` work, and a follow-up of it requests `qa.follow` work. The route does not apply. The host session is the consumer. Checkmate starts no runner, and the built-in runner refuses this work. The same rules apply as to other work: one open work for each dedupe key, one test of a plan at a time, the free plan, the replicant limit, and no lost processes.

- The first `explore next` (the `next_tester_steps` tool) claims the work with the kind `session` and the consumer `qa:<harness>`. The harness is the harness of the stored start. A second session that asks at the same time is refused.
- The claim belongs to one host session. Claude Code gives each shell command of a session, and of its sub-agents, the variable `CLAUDE_CODE_SESSION_ID`. The claim stores the SHA-256 digest of it. Each later call needs the same ID, and the write checks it. A call with no ID is refused: "Only a Claude Code host session runs the steps of a session test." A call from another host session is refused as "claimed by another session". It does not read or use the token file. Pi has no session path.
- The claim lasts one session period, and each call renews it. The default is 1200 seconds. The longest level of a test gives a replicant 900 seconds for one task, and 300 seconds is the margin for the host to call again. Set `sessionSeconds` of the QA service route, or Settings > Services, to change it (60 to 86400). A long session that a person attends can set 3600. The cost: a host that dies holds its target for up to two periods, one until the claim expires and one more for the fence.
- `explore pause` keeps the leases of the session: a new grant would run the prepare command and reset the data of the test. A paused claim renews for the claim time of a person, as a take on the work page does. The next call after the resume renews it for the session period again.
- Only the session claims this work. `work claim` with the kind `external` or `builtin` is refused, and `work next` and `next_work` over HTTP do not offer the work. `work claim` with the kind `session` is refused for every work: only `explore next` makes such a claim. A person can take it on the work page.
- The claim write also writes the claim token to `.checkmate/claims/<workId>.session` and creates the record of the owner mark in `.checkmate/runtime/owned/`. The token of a person who takes the work is in another file, `.checkmate/claims/<workId>`. The calls `explore next`, `explore started`, `explore done`, and `explore pause` use the token of the session, and only while it holds a live claim of the kind `session`. Each write of these calls records the work ID and is checked against the live claim inside the write.
- A call before the first `explore next` is refused. A call after the claim of the session ended is refused with the state: cancelled, expired, ended, or claimed by another consumer, for example a person who took the work over. Before it refuses, the call stores an expiry that only the clock shows, ends the processes with the mark of its own claim, forgets the token, and runs the cleanup that the data owes. When the session gets this refusal, it ends its agents and reports. A session that lost its token gets the refusal "claimed by", with `checkmate explore stop <explorationId>` as the way out.
- Two calls at once never give one action twice. The write that stores the actions checks that no other call stored actions or steps after the read. Else it refuses, and the session calls `explore next` again.
- When the claim ends with no result of the session (a cancel, an expiry, a take-over, or a stop), its leases stay held. This is the fence: the agents of the host can still act on the target. `lease list`, `work show`, and the work page name the cause and the command that frees it. The fence ends at the first of these:
  - The next call of the session is refused. It ends the processes with the mark of the claim. When none is left, it stores the end of the fence.
  - One more session period passes after the stored end, and no process with the mark is left. The recovery checks this.
  - A person runs `checkmate work unfence <workId> --reason "<why>"`.

  The cleanup of the data runs only after the fence ends. A result or a failure that the session gives itself has no fence.

- `work show` and the work page give the state of the host session: `paused` (the test waits for the oracle), `silent` (no call yet in this period), `expired` (the claim expired, and the fence holds the target), or `fenced` (the claim ended another way, and the fence holds the target). `lease list` gives the same state for each lease that the session holds.
- Before the first action of each phase, the call asks for the leases of the work. The grant runs the prepare command. The write that stores the actions of the agents checks again that the lease is granted. When the lease waits, the reply has a `wait` action with `retryAfterSeconds`. Start no agent. Call `explore next` again after that time. When the lease is refused, the work fails with the cause `resource_unavailable`.
- The operation `lease request` has the work ID. These operations have none: the claim itself, `lease prepare` (it stores the end of the prepare with no guard, so the slot does not wait on a claim that is gone), and the recovery and cleanup bookkeeping of all work.
- The end of the phase finishes the work. The completion check runs first and writes nothing. When it refuses, the work folder and the claim stay, and the reply names `checkmate explore stop <explorationId>` as the way out. When the plan still needs rules, the reply gives `rulesReason`: the reason of the rules stage, else a fixed text. With no recorded explorer session, the work fails with the cause `agent_unavailable`. The cleanup of the lease runs when the work ends.
- Each task of an agent with a shell (study, test, follow, record, repair, verify, and the repair of the verifier) tells the agent to start each shell command with `export CHECKMATE_OWNER=<mark>;`. The mark is the owner mark of the current claim. A follow-up has a new claim, so its tasks have a new mark that replaces the earlier one. When the claim ends, the next call ends the processes that have the mark.

Limit: a sub-agent of the host that does not obey its task starts processes with no mark. Checkmate does not know these processes and cannot end them. End them in the host session.

#### The data of the target

The request runs no prepare command. The request can wait a long time for its consumer. Checkmate runs the prepare command of the target when it grants the leases of the `qa.explore` work, for each consumer. With `reset.owner: factory`, the grant requests `factory.prepare` in place of the command. See [Leases](#leases). A consumer that is not built in calls `lease request` after its claim and before it tests.

#### An external consumer

An external consumer can poll, claim, report, finish, and fail over HTTP. It cannot save rules or journal entries over HTTP in this version. To record them, the consumer runs the CLI in the workspace with its token in `CHECKMATE_WORK`, with `checkmate plan save` for the plan of a `qa.explore` work and `checkmate explore log` for its exploration or follow-up. A consumer with no access to the workspace can finish only a plan that has its rules, and it gives a `reason` for no entry.

#### What the supervisor writes

The supervisor records the person who requested the work as the actor of its writes. It reports its steps, the activity of the replicants, the usage of the host, and its processes. Each report renews the claim. The supervisor also sends a report with no items at each quarter of the claim time. The supervisor and its recorders write under the claim, so each of their operations records the work ID. Before it finishes, the supervisor saves the first revision of the plan and the findings run under the claim. The journal entries stay when a work fails.

A refused write is recorded as a rejected operation. This records the attempt in the log. The work and its records do not change. The cleanup debt of a target is bookkeeping too. Each debt belongs to one run or exploration. Checkmate removes only that debt, in one transaction, after its cleanup command passes. One process owns the cleanup command of a debt while the command can still run, and only that process changes the debt. At the time limit, Checkmate ends the command through the same process teardown as prepare. If the command ignores SIGTERM, Checkmate sends SIGKILL. A failed cleanup stays owed. The command runs after the processes of the test have ended. If Checkmate stops after the command and before it removes the debt, the command runs again later. Thus a cleanup command must be safe to run two times.

#### The end state

An exploration ends as its work ends. Checkmate holds these rules:

1. The work decides the end. `failed` work gives a `failed` exploration, `cancelled` work gives `stopped`, and `expired` work gives `interrupted`. Checkmate reads the expiry from the claim of the work, not from a process ID.
2. Each end is one transaction. The `result` event and the `done` or `followed` event are in one operation. So are the `failed` event and the failed `done` or `followed` event, and the `cancelled` event and the stop of the exploration. This is true for the built-in supervisor and for any other consumer.
3. A terminal work does not change. `explore stop` is refused when the exploration has ended or is `interrupted`. The refused stop still ends the processes that the ended claim left.

| Event                                        | Work        | Exploration   | Reason                                                                |
| -------------------------------------------- | ----------- | ------------- | --------------------------------------------------------------------- |
| The consumer finishes                        | `result`    | `completed`   |                                                                       |
| The consumer fails, or `work fail`           | `failed`    | `failed`      | The reasons of the failure                                            |
| `explore stop` without `--explorer`          | `cancelled` | `stopped`     | `Stopped by <actor>: <reason>`                                        |
| `work cancel`                                | `cancelled` | `stopped`     | `Stopped by <actor>: <reason>`, with the reason of the cancel         |
| `explore stop --explorer` for each replicant | `cancelled` | `stopped`     | `Stopped by <actor>: <reason>` of the last stop                       |
| The claim expires                            | `expired`   | `interrupted` | `The claim of the test expired: its consumer stopped before the end.` |

A stop of one replicant cancels nothing. The other replicants continue, and the work stays claimed. When you stop the last replicant, the supervisor cancels the work, and the cancel stops the exploration.

When no session is recorded, the work fails with the cause `agent_unavailable`. When the plan still has no rules after a second attempt to derive them, the finish is refused, and the work fails with the cause `refused`.

#### The processes of a claim

A process ID is no identity: the operating system gives a free ID to the next process. Checkmate sends a signal in two cases only, and never to a process group:

- A process signals a child that it started itself and that has not exited. The system keeps the ID of such a child.
- Checkmate signals a process that has the owner mark of a claim in its environment, after the claim has ended.

Checkmate holds these rules for the processes of a built-in claim:

1. Each claim has an owner mark, which is a random value. The runner writes the mark to the record of the claim, `.checkmate/runtime/owned/<workId>.<claim>`, before it starts a process. The runner gives the mark to each process that it starts, as `CHECKMATE_OWNER` in the environment of that process, and each descendant inherits it. The runner does not change its own environment. Thus the mark of a process says: a process of this claim started me.
2. One function ends the processes of a claim, and each caller uses it: the runner, a stop, a start, the review UI, and `checkmate work recover`. It does nothing until the exact claim has a stored end: a result, a failure, a cancel, a stored expiry, a stored requeue, or a later claim. An expiry that only the clock shows is not sufficient.
3. That function sends SIGTERM, then SIGKILL, to each process that has the mark, by its own process ID. It reads the mark of each process again immediately before the signal. A mark in the arguments of a process is no proof.
4. While a claim is live, only its runner ends a process, and only a child that the runner started itself: a replicant that you stop with `explore stop --explorer`, and a child that passes its time limit. The processes that such a child started end with the claim.
5. A runner that gets SIGTERM or SIGINT fails its work first. Then its processes end as after any other end. If the runner cannot store the failure, it ends only the children that it started itself, and it reports that.
6. Each 2 seconds the runner writes to the record each process that has the mark, and each descendant of one. A recorded process that is alive and shows no mark gets no signal. Checkmate reports it with its process ID and its command.
7. The record goes only when no process with the mark is left and each recorded process is known to be gone. When the list of processes cannot be read, or does not show a recorded process that the system still has, Checkmate sends no signal, keeps the record, and reports that the processes are not known.
8. A record for a claim that the work never had is reported and left. Its processes get no signal.
9. One process at a time ends the processes of a claim.
10. A new test or follow-up does not start while a claim that is not live still has its record. Each start, from the CLI, the review UI, or a host tool, first stores each expiry and ends the processes of each ended claim. A plan stays held while a claim of its test has no stored end.

A work command that writes, the review UI, `explore stop`, each start, and `checkmate work recover` end the processes of each claim that has ended. After `work finish`, `work fail`, and `work cancel`, and before `lease request` decides, Checkmate also runs the cleanup that each ended run or exploration owes. A command that only reads, such as `work show`, ends no process.

`checkmate work recover` ends each fence of a session that is one session period old, ends the processes of each claim that has ended, runs the owed cleanup of each ended run or exploration, and prints what is left. It exits 1 when a process is left, when the processes are not known, or when a cleanup fails. The reply gives each failed cleanup in `cleanupFailures`. When it reports a process that it cannot prove, examine the process and end it by hand. Then run the command again: the record goes, and a new test can start.

These are the known limits:

- The mark can be copied. A program that puts the mark of a claim into the environment of its own processes makes them processes of the claim for Checkmate. Checkmate does not defend against that.
- Between the last read of a mark and the signal, a process can end and another process can get its ID. This time is very short.
- macOS hides the environment of its own system programs, such as `/bin/sh` and `/usr/bin/curl`. Checkmate cannot prove such a process. If the runner recorded it, it is reported. If it started and lost its parent between two records, Checkmate does not know it.
- A process that removes the mark from its environment is not proven, with the same result.
- A runner that you start by hand with `checkmate work run` has no mark. Its children end. The runner itself gets no signal and exits by itself when its claim ends.

Checkmate prefers a process that stays alive to a signal to a process of another program.

When the claim of the supervisor has ended, for example after a cancel or an expiry, the supervisor stops:

1. It starts no new replicant, recorder, merger, verifier, or rules session, and no new model query.
2. It keeps the tool folders in the work folder.
3. It writes nothing more, and exits. The runner then ends the processes of the claim.

A runner that cannot read the state of its claim ends no process. It continues until it can read the state. A built-in consumer that returns with no result fails its work first, and its processes end after that.

A built-in explorer appends each observation, defect, or question to its findings file as it works. If a tool blocks a check, the explorer records the check and the tool message. The recorder saves those findings even if the test turn ends with an error. The exploration report and work receipt list unchecked checks and their reasons.

A work of an exploration has one attempt and no deadline. A supervisor that stops reporting leaves the work `expired` when its claim expires. Until then the exploration shows its last state. Checkmate does not run the exploration again. Start a new test: `explore start` for the same plan and build requests a new work with a new exploration.

A suspended computer does not report. When the suspend is longer than the claim time, the work expires and the exploration is `interrupted`. To let a test continue after a longer suspend, set a longer `claimSeconds` on the QA route in Settings > Services.

### Stage work

The four QA stages are work: setup, plan, revise, and execute. A `qa` command or the `request_work` tool requests the work. The route of the work type decides the consumer: the built-in QA consumer, an external consumer, or a person on the work page. The subject is the plain ID. The dedupe key is `<type>:<subject>`.

| Type         | Subject   | Input                                                                                                   | Completion check                                                                                                                                  | `completed` detail                                                                   |
| ------------ | --------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `qa.setup`   | target ID | [`work-qa-setup`](../plugin/contracts/work-qa-setup.schema.json): `targetId`, `launch`                  | A `target save` of the target under this work that was not refused.                                                                               | `targetId`, `revision`, `operation`                                                  |
| `qa.plan`    | plan ID   | [`work-qa-plan`](../plugin/contracts/work-qa-plan.schema.json): `planId`, `build`, `instance`, `launch` | A `plan save` of the plan under this work. Revision 1 exists. Each requirement has a test or an open gap.                                         | `planId`, `revision`, `operation`, `build`, `instance`, `notReady`, `explorationIds` |
| `qa.revise`  | plan ID   | [`work-qa-revise`](../plugin/contracts/work-qa-revise.schema.json): `planId`, `launch`                  | A `plan revise` of the plan under this work. No decision is pending and no check needs a migration.                                               | `planId`, `revision`, `operation`                                                    |
| `qa.execute` | run ID    | [`work-qa-execute`](../plugin/contracts/work-qa-execute.schema.json): `runId`, `attempt`, `launch`      | The run is in the attempt of the request. Each selected test has an outcome that was written under this work, or that the run had at the request. | The data of the run finish, and `runId`                                              |

The check reads only the operations that have the work ID of this work, in the transaction of the finish. The reply of a consumer is no proof. `attempt` of `qa.execute` is the attempt of the run at the request.

While a `qa.execute` work is open, its run belongs to the work. A check, a close, a finding, or a gap of the run is accepted only under the claim of the work. `run finish` and `run resume` are refused, also under the claim: only the finish of the work finishes the run. An outcome that the run had before the request stays and counts.

The finish of `qa.execute` finishes the run in the same transaction. The work receipt gives the run's `completion`, verdict counts, coverage, and an `unchecked` list with reasons. A run with a test or step tool error finishes as `completed_with_errors`. A deadline finishes the run as `interrupted`. A test skipped for an operational reason or a failed cleanup can finish the run as `operational_error`. The built-in launcher retries a failed Playwright CLI browser start once. If a session closes, it tries to reopen that session once. Take a new snapshot before retrying an action. A failed assertion needs a defect finding before the finish. Record it under the claim with `checkmate run finding <runId>`. The reply can give `cleanup` and `cleanupReason`. The defaults are `not_applicable` and `The consumer reported no tool session.`.

#### Request stage work

```sh
checkmate qa setup <targetId>
checkmate qa plan <planId> --build <build> [--instance <instanceId>]
checkmate qa revise <planId>
checkmate qa execute <runId>
```

Each `qa` command also takes `[--allow <rule>]... [--claude-arg <arg>]... [--timeout <seconds>] [--wait <seconds>]`. `--timeout` is the time limit of each worker call, from 1 to 3600 seconds. The default is 300. `--wait` waits up to 3600 seconds for the end, as `work wait` does. The reply of the wait then also gives `workId` and `recorded`.

The request reads the subject after the write lock:

- `qa setup` needs a target request. Run `checkmate target open` first.
- `qa plan` needs a plan in plan mode with no revision, a build, and an active instance of the target that serves the build. A plan in exploratory mode is refused: `Plan <planId> is in exploratory mode. qa.plan writes the tests of a plan in plan mode.` A plan that waits for its first build is refused. `--build` defaults to the build of the plan request. With one active instance, `--instance` is optional. The recipes of the plan tools must be valid.
- `qa revise` needs a plan revision with a pending decision or a check to migrate.
- `qa execute` needs a started run that is not finished. The authentication of the target must be the same as at `run begin`. The promotion of a permanent run must be valid.

An operator or chat turn requests this work. The request is refused while processes of an ended claim remain. When an open work has the same type and subject, the request starts nothing. It returns that work with `recorded: false`.

With a built-in route, the request fixes the launch in `input.launch`: the harness, the tool rules, the host arguments, the time limit, and `nativeTools`. The harness is the `harness` of the route, else `CHECKMATE_HARNESS` of the requester, else the coding harness of the workspace. For Claude Code, the tool rules are the `--allow` rules, else the replicant rules of the workspace on the Settings page. Pi refuses `--allow` and `--claude-arg`. The request then starts the common runner, `checkmate work run <workId>`. The `next` line of the reply is `checkmate work wait <workId>`.

With any other route, the request has no `launch` and starts no runner. It refuses `--allow`, `--claude-arg`, and `--timeout`, because they have no effect. The built-in consumer does not run that work, also after a change of the route. The `next` line of the reply is `checkmate work show <workId>`.

The `request_work` tool takes `type`, `subject`, `build` and `instance` for `qa.plan`, and `waitSeconds`. It uses the replicant rules of the workspace and gives the workers the Checkmate host tools. It waits up to `waitSeconds` and returns the reply of `work wait`, with the `workId` and the `route`. The default is 3600 for the built-in route and 0 for any other route. The request is not the result of the stage: only the status `completed` says that the work is done. With the status `running` and the route `builtin`, call the tool again with the same values and the `workId` of the reply. The call then waits for that work and requests nothing. With the status `running` and any other route, another consumer does the work, and the reply says so.

A stage work has one attempt and no deadline. An expired claim ends the work. Checkmate does not run a stage again. Request new work. When a `qa.execute` work fails, is cancelled, or expires, the run is `started` and keeps its records. To continue it, run `checkmate run resume <runId>`, then `checkmate qa execute <runId>`. To end it, run `checkmate run finish <runId> --completion interrupted`. A finished run can be the source of `checkmate run begin --retest-of`.

#### Processes of a claim

The runner gives its children an owner mark for teardown and the claim token in `CHECKMATE_WORK` for writes. Each write checks the claim after the write lock and records the work ID. The runner checks the claim before it starts a worker.

#### The built-in consumer

The runner claims the work as `qa:<harness>` and starts the workers. Each worker gets the claim token in `CHECKMATE_WORK`, so each write of the stage records the work ID. The actor of a worker is `<harness>:qa.<stage>`, for example `claude:qa.plan`. The worker of `qa.plan` reads the brief `references/qa-plan.md`. The worker of `qa.revise` reads the brief `references/qa-revise.md`. After each worker call, the consumer reports one `step` item and one `usage` item. The `usage` item gives `observedModels`, `costUsd`, `costPartial`, and `modelFallback`.

- A plan or revise worker gets a corrective round when its save is refused.
- The `qa.plan` worker gets the build and the instance. When the running build contradicts a value that a source states, it opens one exploration under the work and logs the claim there. `explorationIds` of the result names these explorations.
- The execute consumer runs the tests in order, resets the data before each test, and gives each test two worker calls. It closes a test that has no result as `error`. Then it finishes the work, and the finish records the run outcome. After a `completed` finish it removes the temporary folder of the run and runs its cleanup.

The work fails with the cause `deadline` when a worker passes its time limit, `agent_unavailable` when a worker fails, `tool_unavailable` when a worker returns `needs_decision`, and `refused` when the completion check refuses the finish.

#### Another consumer or a person

An external consumer or a person claims the work, sets `CHECKMATE_WORK` to the token, and runs the record commands of the stage. Then it runs `checkmate work finish`.

| Type         | Record commands                                                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `qa.setup`   | `checkmate target save <targetId>`                                                                                                                                                               |
| `qa.plan`    | `checkmate plan save <planId>`. For a contradiction in the running build: `checkmate explore open <planId> --build <build> --instance <instanceId>` and `checkmate explore log <explorationId>`. |
| `qa.revise`  | `checkmate plan revise <planId>`                                                                                                                                                                 |
| `qa.execute` | `checkmate run check` and `checkmate run close` for each selected test. Give `cleanup` and `cleanupReason` in the reply of `work finish`.                                                        |

The cleanup command of a run is the debt of the grant of its `qa.execute` lease. It runs after the work has ended, as for an exploration. `run finish` runs no cleanup, and its reply has no `cleanupFailures`: `checkmate work recover` and `lease list` report a failed cleanup. The work page in the review UI has a form for each stage type. The form writes the same records under the claim of the page, then finishes the work.

### Factory work

Factory is the development service. It builds and fixes the product under test. It can also prepare and clean the test data of a target. Checkmate has no built-in Factory agent. The default consumer is a person in the review UI. A route can send Factory work to an external system. Checkmate starts no process for Factory work and does not know the processes of Factory. See [Use Checkmate from a factory](factory.md#factory-work) for the workflow and for an external consumer.

| Type              | Subject                      | Requested by                                            | Input                                                                                                                                      |
| ----------------- | ---------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `factory.build`   | plan ID                      | `factory build`                                         | [`work-factory-build`](../plugin/contracts/work-factory-build.schema.json): `planId`, `targetId`, `build` or null, `source` or null        |
| `factory.fix`     | plan ID                      | `factory fix`, `claim handoff`                          | [`work-factory-fix`](../plugin/contracts/work-factory-fix.schema.json): `planId`, `targetId`, `claimIds`, `runIds`                         |
| `factory.prepare` | exploration ID (data marker) | The lease grant of a target with `reset.owner: factory` | [`work-factory-prepare`](../plugin/contracts/work-factory-prepare.schema.json): `targetId`, `instanceId`, `marker`, `leaseId`, `resources` |
| `factory.cleanup` | exploration ID (data marker) | The recovery, after the release of that grant           | [`work-factory-cleanup`](../plugin/contracts/work-factory-cleanup.schema.json): `targetId`, `instanceId`, `marker`, `leaseId`              |

| Type                           | Reply of the consumer                                                                                                                                                   | Completion check                                                                                                                   |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `factory.build`, `factory.fix` | [`factory-delivery`](../plugin/contracts/factory-delivery.schema.json): `build`, `instanceId`, and for a new instance `instance` (as the body of `target instance add`) | See [The reply of a delivery](#the-reply-of-a-delivery).                                                                           |
| `factory.prepare`              | [`factory-prepare-reply`](../plugin/contracts/factory-prepare-reply.schema.json): `status` (`completed` or `failed`), `facts`, `reason`                                 | `completed` needs `facts`, a text of at most 8192 characters. Give an empty text when there are no facts. `failed` needs `reason`. |
| `factory.cleanup`              | [`factory-cleanup-reply`](../plugin/contracts/factory-cleanup-reply.schema.json): `status`, which is `completed`                                                        | A reply with `failed` is refused. Fail the work with `work fail`: the slot stays held, and Checkmate requests the cleanup again.   |

Each Factory work has two attempts and no deadline. The dedupe keys are `factory.build:<planId>`, `factory.fix:<planId>:<digest of the claims and the runs>`, `factory.prepare:<slot lease ID>`, and `factory.cleanup:<slot lease ID>`. The cause of `factory.prepare` and `factory.cleanup` is the work that holds, or held, the lease. With all links off, Checkmate requests no work after a Factory result. The links `fixAfterAcceptedClaim`, `retestAfterBuild`, and `planAfterBuild` request it when they are on: see [Routes](#routes). The `request_work` tool does not request Factory work.

#### Request Factory work

```sh
checkmate factory build <planId> [--build <build>] [--source <text>]
checkmate factory fix <planId>
checkmate claim handoff <planId> <claimId...>
```

Each of these is a command of a person. Checkmate does these checks inside the write of the request, after the write lock:

- The plan exists.
- The route of the work type is not built in.

The reply gives `workId`, `type`, `recorded`, `route` (the consumer kind of the route), and the `next` line `checkmate work show <workId>`. The commands have no `--wait`. Run `checkmate work wait <workId>` to wait for the end.

`factory build` requests the build of a plan:

- When the plan has an open `factory.build` work, the command records nothing. It returns that work with `recorded: false`.
- The build is `--build`, else the build that the [first-build wait](#the-first-build-wait) names, else the build of the plan request. With none of them, the build is null, and Factory chooses the build.
- When the wait names a build, `--build` must name the same build: `Plan <planId> waits for build <build>, not <other>.`
- Checkmate refuses a build that the plan has tested (`Plan <planId> has tested build <build>.`) and a build that an active instance of the target serves (`Instance <targetId>/<instanceId> serves build <build>. Nothing to build.`).
- `--source` is text for Factory, for example a branch, a commit, or a ticket. It is at most 2000 characters.

`factory fix` requests the fix of each open defect of the plan that Factory does not have: each open claim in the state `observed`, `confirmed`, or `accepted`, and each run with an open defect, that is in no open fix work and in no [testable delivery](#the-reply-of-a-delivery). When there is none, Checkmate refuses: `Plan <planId> has no open defect outside Factory work.`

`claim handoff` requests the fix of the claims that you name. It records no run.

- Each claim must exist (`Unknown claim <claimId> of plan <planId>.`).
- Each claim must be `observed`, `confirmed`, or `accepted`: `Claim <claimId> is <state>. Factory fixes an observed, confirmed, or accepted claim.`
- Each claim must be open: `Claim <claimId> is closed. Factory fixes an open claim.` A claim that a retest found fixed is closed.
- `claim handoff` has no `--to` and no `--undo`. To stop a fix, cancel its work: `checkmate work cancel <workId> --reason "<why>"`.

A claim or a run is in one open `factory.fix` work at most. Checkmate refuses a claim or a run that another open fix work has: `Claim <claimId> is in open Factory work <workId>.` or `Run <runId> is in open Factory work <workId>.` When the chosen claims and runs are exactly those of an open fix work, the command records nothing. It returns that work with `recorded: false`.

The claim view gives `fix` in place of the earlier `handoff`: the latest `factory.fix` work that names the claim and is open or has a result, as `{ workId, state, build, instanceId, testable }`. `state` is `requested`, `claimed`, or `result`. `build` and `instanceId` are the delivery after the result, else null. `testable` is true when QA can test the delivery. `checkmate claim list` prints `fix=<workId>:<state>`.

#### The reply of a delivery

The consumer of `factory.build` and `factory.fix` finishes the work with the build and the instance that serves it. The build is new. The instance is new, or it is an active instance that the delivery redeploys. For a new instance, give its entries in `instance`:

```json
{
	"build": "shop-build-2",
	"instanceId": "fix-2",
	"instance": { "entries": { "web": "http://127.0.0.1:4174" } }
}
```

The completion check runs inside the write of the finish. It gives each reason that applies:

- The reply fits the schema, and `build` is a valid build.
- For `factory.build` with a named build in the input, `build` is that build.
- The plan has not tested the build: `Plan <planId> has tested build <build>. Deliver a build that the plan has not tested.`
- `instance.build`, when given, is `build`.
- The build is new for the target. A build that an instance of the target serves, active or retired, is refused: `Instance <targetId>/<instanceId> serves build <build> already. Deliver a build that is new.` This also applies to an instance that a person added after the request. For `factory.build`, the reason adds how to stop the work: `checkmate work cancel <workId> --reason "<why>"`. A build that an instance served before a redeploy is refused: `Instance <targetId>/<instanceId> served build <build> before. Deliver a build that is new.`
- A new instance needs `instance`: `Instance <targetId>/<instanceId> does not exist. Give its entries in instance.` It passes the checks of `target instance add`: the instance ID, the entries of the profile, and the production rule.
- An instance that exists is a redeploy. It must be active: `Instance <targetId>/<instanceId> is retired. Deliver to an active instance or use a new instance ID.` Leave `instance` out. When you give `instance`, its values must be the stored values, apart from the build: `Instance <targetId>/<instanceId> exists with other values. An instance does not change. Leave instance out to redeploy, or use a new instance ID.`
- A redeploy needs an instance that no test uses. Each use gives one reason: `Instance <targetId>/<instanceId> is in use, so its build cannot change now: <use>. Finish again when it is free, or deliver to a new instance ID.` A use is a hold on the instance, as `lease list` gives it (a live lease, a prepare that can still run, processes that are not proven gone, an owed cleanup, or a Factory cleanup that is not done), `run <runId> is started` for a run with no result, or `exploration <explorationId> is running`.

A finish that fails the check writes nothing. The claim stays open, so correct the reply, or wait until the instance is free, and finish again. When the check passes, the same write records the delivery. A new instance gets its instance row with the build. A redeploy gets one `instance_builds` row with the build, and changes no other instance and no plan. Each row has the operation of the finish, and that operation has the work ID. The reply retires no instance: retire an old instance with `target instance retire`. The `completed` detail gives `planId`, `targetId`, `build`, `instanceId`, and `redeployed` (true for a redeploy). For `factory.fix` it also gives `claimIds` and `runIds`.

After the finish:

- A `factory.build` that serves the build of the first-build wait ends the wait. A plan in plan mode then has the state `needs_plan` on QA.
- A `factory.fix` delivery is testable when the plan has not tested its build, and its instance is active and serves the build. A later redeploy of the instance ends this: the later delivery is testable, and the defects of the earlier delivery go back to Factory. A `factory.build` delivery gives no retest guidance.
- Each testable delivery covers the open defects that its work names: the claims, or the runs. The reason is `Factory delivered build <build> on instance <instanceId> for <claim or run IDs> (work <workId>).` For a claim, the `next` line is `checkmate test <planId> --build <build> --instance <instanceId> --allow Read --allow Bash`. For a run defect, it is the `run begin … --retest-of <runId>` line with `--build <build> --instance <instanceId>`, one for each run that the delivery names.
- When a testable delivery covers each open defect, the state is `needs_retest` on QA, with one reason and one retest line for each delivery.
- Else the state stays `defects_open` on Factory. It gives the reason and the retest line of each testable delivery, and the lines that request a fix of the other defects.
- After a person retires the instance of a delivery, the delivery is not testable. Its defects are open for Factory again, and `factory fix` can request them.
- With `retestAfterBuild` off, Checkmate requests no retest, and a person requests it. With it on, a `factory.fix` result requests the retest of the claims and the runs that the fix names.

### Leases

A work holds its leases before it touches the target. A lease is one unit of a resource: a slot of the instance, or one resource of a kind, for example one test account. These work types need leases: `qa.explore`, `qa.follow`, `qa.plan`, and `qa.execute`. A `qa.plan` work and a `qa.execute` work need a slot of their instance and one account. The grant of a `qa.plan` work prepares nothing. The grant of a `qa.execute` work prepares the data of its run. A `qa.setup` work and a `qa.revise` work touch no instance and ask for no lease. Checkmate derives the need from the work: the instance, the number of replicants, whether the grant prepares the data, and the data reset of the profile that the run or exploration is pinned to. A later change of the profile does not change the prepare, the cleanup, or the slots of that work. The call gives only the claim token. If the instance serves a different build from the work, Checkmate refuses the lease and fails the work.

```sh
checkmate lease request [--token <token>]
checkmate lease release [--token <token>]
checkmate lease list
checkmate target instance add <targetId> <instanceId> --entry <name=value> [--slots <n>]
checkmate target resource add <targetId> <instanceId> <kind> <resourceId> [--reference <name>]... [--facts "<text>"]
checkmate target resource retire <targetId> <instanceId> <kind> <resourceId>
checkmate target resource list <targetId>
checkmate target lease set <targetId> <kind> --per <work|replicant> [--optional] [--max-seconds <n>]
checkmate target lease remove <targetId> <kind>
```

The field `lease` of the reply of `lease request` gives the result:

| `lease`     | Meaning                                                                                                                                                                                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `granted`   | The work holds each lease. The reply gives `marker`, `facts` (the output of the prepare command, or the facts of the Factory reply), `limitAt`, and each lease with its kind, resource ID, `references`, and facts. A repeated request gives the same grant and runs nothing. |
| `waiting`   | Another work holds a resource, or an older request waits. `position` and `waitsFor` say why. Ask again after `retryAfterSeconds`. With `recoverable: true`, the hold ends when `checkmate work recover` runs.                                                                 |
| `preparing` | The work holds each lease, and the data is not prepared yet: another process runs the prepare command of this grant now, or the `factory.prepare` work of this grant is open (`waitsFor` names it). Do not use the target. Ask again after `retryAfterSeconds`.               |
| `refused`   | The reply status is `rejected`, and `reasons` say why. Checkmate cannot grant the lease as the target is set up now. Correct the setup, then ask again under the same claim.                                                                                                  |

Checkmate holds these rules:

1. One write decides a request. Checkmate grants each lease of the request, or none. It reads the claim after it gets the write lock, and it stores each expired claim in the same write before it decides.
2. The oldest waiting request on an instance is decided first.
3. The works that hold a slot of an instance never exceed its slots. An instance whose data reset is a command (`--reset` or `--cleanup` with the kind reset command), or belongs to Factory, has 1 slot. Else the declared `slots` apply. An instance with no declared `slots` has no limit. `target instance list` and `target show` give the declared `slots` and the `effectiveSlots`. Each slot grant stores the slots of the instance at the grant (`slots`, null for no limit). The grant write reads the current holds. It uses the smallest of the slots under the pinned reset, the current profile, and the stored slots of each slot that is held. So a grant with 1 slot holds the instance alone until its hold ends, also after a change of the profile.
4. One resource has one holder. A rule in the `leases` field of the profile names a resource kind. With `--per work`, a work needs one resource of the kind. With `--per tester`, it needs one for each replicant. The target editor calls this choice **replicant**. A new test starts no more replicants than the smallest pool of a `per tester` kind. The grant stores whether a kind is per replicant. The brief uses that stored rule to give each replicant its own resource. A kind is required by default: a work that needs more resources than the pool has is refused. A kind set with `--optional` and with no resource is left out of the grant. A retired resource is not granted again. The kind `slot` is reserved.
5. A lease has no clock of its own. Each end of a claim releases its leases in the transaction of that end: a result, a failure, a cancel, an expiry, a take over, and a give back. `lease release` ends a QA execute claim and its work. Use `checkmate run resume` to continue an interrupted test. For other work, `lease release` gives back leases or withdraws a waiting request and keeps the claim.
6. `maxSeconds` ends the claim. The claim expires at the grant time plus the smallest `maxSeconds` of the granted kinds. The reply gives that time in `limitAt`. No report renews the claim past it.
7. A resource is free only when its previous lease has no unsettled debt and no living hook process. In full: the lease has a stored release, the prepare hook of its grant has no process left, the processes of its claim are proven gone, and the cleanup that its grant owes has run and has no process left. For a grant of a target with `reset.owner: factory`, a `factory.cleanup` work of its slot lease must also have a result or a cancel. `lease list` and `waitsFor` name the hold. Run `checkmate work recover`.
8. A hook is one run of a prepare command or of a cleanup command. It has one owner, as a claim has. A write stores the owner. Each process of the hook has `CHECKMATE_HOOK` in its environment, and the hook has a record in `.checkmate/runtime/hooks/` until each of these processes is proven gone. Checkmate ends them with the same function that ends the processes of a claim. The grant stores its prepare command, so a later change of the profile does not change it. Only the owner stores the end of a hook, and only for its own grant or debt. An owner that lost its hook changes nothing.
9. A cleanup debt belongs to the lease of its grant, not to the marker. A later grant never changes or skips the debt of an earlier grant, also when both are for the same exploration or the same claim: it waits until that cleanup has run. A cleanup command does not start while its lease is not released, the prepare hook of its grant has a process left, or the processes of its claim are not proven gone. Checkmate decides this in the write that takes the debt, after the write lock, and only for a debt that is still owed. This applies to each caller, also to `checkmate cleanup <id>`.
10. Nothing touches a resource under the live claim of another work. A person can always see a held resource and free it: `lease list` names each hold and its reason, `work cancel` ends a work, `checkmate work recover` ends the processes and runs the cleanup, `checkmate cleanup <id> --forget` drops a cleanup that cannot pass, and `work cancel` of a `factory.cleanup` work drops a Factory cleanup.
11. Checkmate stores each refusal with its reasons. `lease list`, `work show`, and the reply give them.

A resource record holds names, facts, and `references` to host secrets. It never holds a secret.

The prepare command of the target:

- Checkmate runs it when it grants the leases of `qa.explore`, `qa.follow`, or `qa.execute` work, outside the write lock. A follow-up or resumed run waits for earlier cleanup, prepares fresh data, and incurs its own cleanup debt. The brief gives the prepare facts of the current grant.
- `run begin` and `run resume` run no prepare command and owe no cleanup. The data of a run is prepared at the grant of the lease of its `qa.execute` work, and its cleanup is the debt of that grant.
- `lease request` runs the command before it replies. The built-in runner runs it as a process of its claim. The HTTP binding runs it as a child of the review UI server: the server answers its other callers in that time, and the call replies when the command ends. While the runner waits for a lease, it reports the activity `Waits for a lease.` with the reason.
- Do not remove `CHECKMATE_HOOK` from the environment of a process that the command starts. Checkmate cannot end a process without it.
- The processes of the prepare command belong to the grant. They can live while the work holds the lease. When the lease has ended, `checkmate work recover` ends each of them, also a command that still runs, and then the resource can be free.
- When the owner stops before it stores the end, `checkmate work recover` ends the processes that it left. Then the next request of the claim runs the command again. The command must be safe to run two times.
- The output of the command becomes `facts`. The briefs of the replicants give the facts and the leased resources. `run show --include-plan` gives the facts of the latest prepare of the run in `execution.dataRules`.
- A prepare that fails gives the leases back, and the request is refused with the reason. The built-in runner then fails its work with the cause `resource_unavailable`, and the exploration is `failed`. A run stays `started`: a person resumes it or finishes it as interrupted.
- The cleanup command is owed from the grant. It runs after the work has ended and its processes are gone. These commands run it: `work finish`, `work fail`, `work cancel`, `lease request`, and `checkmate work recover`. The built-in runner runs it when its work ends and while it waits for a lease. The review UI server starts `checkmate work recover` as a child after `finish_work` and `fail_work` over HTTP, and when a lease call over HTTP waits on a hold with `recoverable: true`. A cancel in the review UI runs no cleanup: the next of these commands does.
- When the cleanup command has returned, Checkmate ends each process that it left, and only then is the cleanup done. A cleanup helper checks that it still owns an owed debt before it starts the command. If the command ran and the helper stopped before it cleared the debt, recovery can run the command again. The command must be safe to repeat.
- `checkmate cleanup <id>` runs the owed cleanup of one run or exploration. `checkmate cleanup <id> --forget` removes the debt and runs nothing. Use it when the stored command can never pass. Remove the data by hand first. Both refuse while the data is in use.
- With `reset.owner: factory`, Factory prepares and cleans the data in place of a command. See [Data reset by Factory](#data-reset-by-factory).

#### A run that a person drives

A run gets its data only under a lease. When the instance has a configured slot limit, a resource rule, or a reset hook, `run check`, `run close`, `run finding`, and `run gap` are refused unless they run under a claim that holds a ready slot of the instance of the run: the slot is granted, and its prepare has ended. To drive such a run by hand:

1. Run `checkmate run begin <runId> <planId@revision> --build <build>`. It runs no command.
2. Request `checkmate qa execute <runId>` with the QA route `human`.
3. Claim the work with `checkmate work claim <workId> --kind human --consumer <name>`.
4. Export the claim token as `CHECKMATE_WORK`. Run `checkmate lease request`. If configured, the grant runs the prepare command.
5. Record the tests under the same token. Run `checkmate work finish`. The cleanup runs after the release.

The same lease check applies when `qa.execute` finishes. A run can record by hand without a lease on an instance with no slot limit, resource rule, or reset hook.

#### Data reset by Factory

A target with `reset.owner: factory` (`checkmate setup --data factory`) gives the reset of its data to Factory. Checkmate runs no prepare command and no cleanup command for it, and each instance has one slot. This applies to a work whose grant prepares the data: `qa.explore`, `qa.follow`, and `qa.execute`.

The prepare:

- The write that grants the leases also requests one `factory.prepare` work. Its input names the instance, the marker, the slot lease, and the granted resources that are not the slot. The grant has no hook and no hook owner.
- While that work is open, `lease request` replies `preparing`. `waitsFor` is `Factory prepares the data: work <workId> (factory.prepare) is <state>.`, `recoverable` is `false`, and `retryAfterSeconds` is 5. The work holds its leases. Do not use the target. A repeated request requests no second prepare.
- While the grant has no prepared data, `lease list`, `work show`, and the review UI give the hold: `Work <workId> holds <resource>. It waits for Factory to prepare the data: work <prepareId> (factory.prepare) is <state>.` When the prepare work ended with no prepared data, they give: `Work <workId> holds <resource>. It waits for Factory to prepare the data: work <prepareId> (factory.prepare) ended as <state>. The next lease request of work <workId> gives the slot back. To free it now: checkmate work cancel <workId> --reason "<why>".`
- Only the `lease request` of the live claim stores the end of the prepare. The finish of `factory.prepare` does not change a lease. So the consumer must ask again.
- When the prepare work has a result with the status `completed`, the next request stores `prepared` with the facts, and replies `granted` with those `facts`.
- Any other end gives the leases back: a result with the status `failed`, a failed work, an expired work, or a cancelled work. The next request stores `prepare_failed` with the reason, releases each lease of the grant, and replies `rejected` with `lease: 'refused'`. The hint is `Factory prepares the data of this target. Read work <workId>, then start the work again.`
- When the lease ends while its prepare work is open, Checkmate cancels the prepare work in the same transaction. The actor is `checkmate:leases`, and the reason is `The lease of work <workId> ended.` Each end of a claim and `lease release` do this.
- With a built-in route for `factory.prepare` in a stored setting, the lease request is refused with the text of the route rule.

The cleanup:

- A released Factory grant holds its resources until a `factory.cleanup` work of its slot lease has a result or a cancel by a person. This also applies after a refused prepare.
- The result of a cleanup is `{"status":"completed"}`. A reply with the status `failed` is refused: `A cleanup that failed is not a result. Fail the work with checkmate work fail: the slot stays held, and Checkmate requests the cleanup again.` The claim stays open.
- Checkmate requests `factory.cleanup` only when the data is not in use: the lease has a stored release, and no process record of the claim is left. These requests it: `checkmate work recover`, `work finish`, `work fail`, `work cancel`, `lease request`, the start of a test or a run, the end of the built-in runner, and the review UI each second. Each released grant gets one open cleanup work at a time.
- A failed or expired cleanup work does not settle the grant. The next of these calls requests a new cleanup work.
- The operator can cancel a cleanup work in the review UI or with `work cancel`. The chat assistant can cancel it in the operator’s turn.
- While the cleanup work is open, `lease list`, `work show`, and `waitsFor` give: `Work <workId> gave back <resource>, and Factory has not cleaned the data of <markerId>: work <cleanupId> (factory.cleanup) is <state>. Factory finishes it. A person can take it in the review UI, or drop the cleanup: checkmate work cancel <cleanupId> --reason "<why>".` The hold is not recoverable: `checkmate work recover` does not do the work of Factory.
- Before the request, they give: `Work <workId> gave back <resource>, and the Factory cleanup of <markerId> is not requested yet. Run checkmate work recover.` The hold is recoverable.
- To free the slot, a person takes the cleanup work in the review UI and finishes it, or cancels it with `checkmate work cancel <cleanupId> --reason "<why>"`. Clean the data by hand before you cancel.

`lease list` reads only. It gives the held leases, the waiting requests with `waitsFor`, and the latest refusals with their reasons. `work show` gives the leases of a work. `work list` gives `lease` for the live claim: `granted`, `waiting`, or null.

The review UI shows the same records:

- Activity shows the lease state of each open work. When a lease is held, waits, or was refused, Activity also shows Leases: Held, Waiting with the first `waitsFor` sentence, and Refused with the reasons. Each row opens its work.
- The work page shows each lease of the work, with its times and its reasons. A waiting lease shows its `waitsFor` sentences.
- The exploration page shows a notice when its work waits for a lease.
- Settings > Targets shows the declared and effective slots of each instance, and its resources.

These are the known limits:

- The queue is cooperative. A request keeps its place while its claim is live, also when its consumer does not ask again. The requests behind it wait, also when their own resources are free. A cancel, `lease release`, or the expiry of the claim removes the request.
- A waiting consumer must ask again. Checkmate does not call a consumer when a resource is free.
- A hook process that Checkmate cannot end holds its resource: a process that survives SIGKILL, or a process whose environment lost `CHECKMATE_HOOK`. Checkmate cannot see the second kind. End such a process by hand, then run `checkmate work recover`.
- `checkmate work recover` cannot end a process that it cannot prove. It reports the process, and the resource stays held until a person ends the process and runs the command again. When it reports a record in `.checkmate/runtime/owned/` or `.checkmate/runtime/hooks/` that it cannot read, do this: find the processes of that work with `ps`, end each one, delete the record file, and run `checkmate work recover` again. Delete the record only when no process of the work is left.
- A test in a Claude Code session (`--session`) asks for its lease only when the session calls `explore next`. A session that does not ask again keeps its place in the queue until its claim expires. Then the fence holds the target for one more session period after the stored end. The UI timer and lease polling settle the fence once that period passes and the marked processes are gone. See [The session consumer](#the-session-consumer).
- Checkmate does not know the processes of an external Factory. A cancel of `factory.prepare` ends the work in the record. The prepare can still run outside Checkmate. The Factory consumer must stop it.

## Record and limits

The record is `.checkmate/checkmate.db` in the workspace. Ignore `.checkmate/checkmate.db*`, `.checkmate/tmp/`, `.checkmate/routes/`, and `.checkmate/ui.json` in Git. Keep `.checkmate/recipes/` trackable. Export data when you need a file to share:

```sh
checkmate export plan <planId@revision> --format md --out plan.md
checkmate export run <runId> --format html --out run.html
```

Checkmate records evidence and decisions. It does not verify that a source is true, judge a model, start the application, or enforce host permissions. For a pre-build review, source matching checks that a quote exists in the named local file; it does not judge the reviewer’s conclusion.

`checkmate log --after <rowid> --json` returns operations after a saved row ID, oldest first. A factory can poll this record and notify its oracle. Checkmate does not send notifications.
