# Services and work events

## Active contract

Checkmate records each dispatch as work in SQLite. QA tests the product, Factory delivers builds and fixes, and Oracle makes decisions. The assistant belongs to core. Each chat turn is work.

A route selects a consumer for a service or work type. Requests and decisions can trigger more work through links. Each link is off by default. Core always records Oracle waits and releases leases when their claims end.

### Work lifecycle and records

A work envelope contains `workId`, `type`, `subject`, `input`, `cause`, `dedupeKey`, `requestedBy`, `requestedAt`, `deadlineSeconds`, and `attempts`. Its body is immutable. The work row stores its SHA-256 digest. The input schema for each type is in [the contracts directory](../../plugin/contracts/).

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'darkMode': true, 'background': '#0a0600', 'primaryColor': '#0a0600', 'primaryTextColor': '#ffb000', 'primaryBorderColor': '#ffb000', 'secondaryColor': '#1a1200', 'tertiaryColor': '#1a1200', 'lineColor': '#b37a00', 'textColor': '#b37a00', 'transitionColor': '#b37a00', 'transitionLabelColor': '#ffb000', 'labelBackgroundColor': '#0a0600', 'noteBkgColor': '#1a1200', 'noteTextColor': '#ffb000', 'noteBorderColor': '#b37a00'}}}%%
stateDiagram-v2
  [*] --> requested
  requested --> claimed: claim
  claimed --> claimed: report with a higher sequence number
  claimed --> result: completion check passes
  claimed --> failed: fail
  claimed --> requested: requeue
  claimed --> expired: last attempt ends
  requested --> expired: deadline passes
  requested --> cancelled: stop
  claimed --> cancelled: stop
  note right of claimed
    A session claim that ends without a result or failure can leave a fence.
    Released leases stay held until an unfenced event.
  end note
```

| Event                                      | Meaning                                                                                                                                                                                                                          |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requested`                                | Core stores the work envelope. An open request with the same dedupe key is reused.                                                                                                                                               |
| `claimed`                                  | Core records the consumer, attempt, expiry, and kind (`builtin`, `external`, `human`, or `session`). It returns a claim token and stores its digest.                                                                             |
| `progress`                                 | Core accepts a sequence number greater than every accepted number for this claim. A number at or below that limit adds no event, even if it is new. An accepted report renews the claim. A lease time limit can cap the renewal. |
| `requeued`                                 | The consumer gives back a claim, a person takes over, or a claim expires with attempts left.                                                                                                                                     |
| `result`, `failed`, `expired`, `cancelled` | The work ends. The same write releases its leases.                                                                                                                                                                               |
| `unfenced`                                 | Core clears a session fence after an acknowledgement, recovery after the additional session period, or operator action.                                                                                                          |
| `wait_ended`                               | A terminal Oracle work releases its dedupe key. Its terminal state stays in its history.                                                                                                                                         |

A consumer writes records under its live claim. The claim limits its commands and subjects. It also links the operation to the work ID. A live assistant claim acts for the operator. A process with no token acts as the operator.

The completion check reads the record and verifies the receipt. A refused finish keeps the claim live and gives the reasons. A repeated finish with the same token returns the stored receipt. First revisions and findings runs from built-in explorations are separate writes under the claim before finish.

The work state comes from its events and the clock. The UI timer settles pending expiry and requeue events. Accepted finish and fail retries return their stored replies. The read-only `work list`, `work show`, and `work next` calls derive state without storing expiry. `work wait` can store expiry and end the processes of an ended claim when it returns. On the process path, `explore wait` waits for teardown after completion, failure, or stop. It reports a timeout if the process record still exists at the deadline.

Work writes refresh the UI through the operation log. The operation has `work:<workId>` and work-derived record subjects such as `work:plan:SHOP-12`. The UI matches those subjects to the pages that display the work.

### QA stages and plan modes

| Work         | Input and completion                                                                                                                                                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qa.setup`   | Read a target request. Inspect any available active instance. Save the profile under the claim with `target save`. The stage requires no instance and acquires no lease.                                                                            |
| `qa.plan`    | Read the plan request and its sources. Use the named build and instance. Take a slot and any required accounts. Save revision 1 under the claim with a test or a gap for each requirement. Use an opened exploration to record an immediate defect. |
| `qa.revise`  | Apply pending decisions or migrate legacy checks. Save the revision under the claim. An enabled revision link can queue a further revision for answers that remain unapplied when the work ends.                                                    |
| `qa.explore` | Test the named plan, build, and instance. Finish with at least one journal entry or a reason. If rules are missing, give a nonblank `rulesReason`. The gate accepts this reason whether or not a source is readable. Session work can supply it.    |
| `qa.follow`  | Test the answers that the earlier exploration has not tested. Finish with journal evidence or a reason. A reason-only finish leaves those answers available to test.                                                                                |
| `qa.execute` | Test a started run. Each selected test needs an outcome recorded under this work or already present when the work was requested. The finish transaction finishes the run.                                                                           |

A request reserves the built-in runner when it plans a local launch. QA stage launch settings live in `input.launch`. Exploration and follow-up launch settings live in the exploration's start or follow record. A runner that never claims can be stranded. `work show` and `work wait` name the recovery command. A stage or exploration work requested for a nonlocal consumer has no local launch.

QA stages and exploration phases have one attempt. A failed, cancelled, or expired execute work leaves the run started with its records. A person can resume the run and request new execution. Only the finishing work finishes a run with open execution work.

The plan request sets the initial mode. The default is `exploratory`. The operator or assistant can change it with `plan mode <planId> <mode> --rationale <text>` or a plan request edit. A live claim that writes the plan holds the change. An edit names started runs and grants that use earlier records.

- An exploratory plan can start on the available product. If its request names a build and the profile has `startup.waitForBuild`, it waits for an instance that serves that build.
- A plan in plan mode with no revision or exploration waits for an active instance. When the request names a build, that instance must serve the named build. When the request names no build, an active instance without a recorded build satisfies the initial wait. The `qa plan` request still needs a build ID. If the selected instance records a build, that ID must match.
- A plan in plan mode with no revision takes `qa.plan` to write revision 1. Exploration start, follow-up, and harvest refuse at this gate. An opened exploration can hold immediate defects that the plan worker records. The status shows open Factory work or how to request a build while it waits.
- Plan mode promotes an accepted passing run. Exploratory mode promotes with the clean-rules gate, using evidence on the promotion build. A recorded verdict must match the current rule text digest. Open claims, questions, untested answers, gaps, or run defects hold the gate. The status and `plan promote` use the same check. An exploratory revision that follows an exploration or follow-up can add tests for the observed rules and remove their generated gaps.

### Factory

Factory routes to an external consumer or a person. The `factory.build` input names the plan and target, with an optional build and source. The `factory.fix` input names the plan, target, claims, and runs. Factory reads their evidence from the record.

The finish receipt of a build or fix gives a build ID and instance ID. It gives the instance body for a new instance. Core verifies the new build and records the instance or the redeployment in the finish transaction. An active instance can be redeployed only when it has no lease hold, started run, running exploration, or open QA work that needs it. QA sees delivered fixes in the retest guidance. A delivery stays testable while the instance serves the build and the plan has recorded no journal entries, assertion observations, run evidence, or run findings on that build. A retest cancelled without those records leaves the delivery available and its defects stay out of new fix requests. Core requests retests only when the corresponding link is on.

For a target with `reset.owner: factory`, a grant requests `factory.prepare`. Its input names the target, instance, marker, and slot lease. The reply is `completed` with facts or `failed` with a reason. QA receives a ready grant after successful prepare. After release, core requests `factory.cleanup` when the grant is clear of processes. A completed cleanup or an operator cancellation frees the hold. A failed or expired cleanup can be requested again.

### Oracle and assistant

| Oracle work      | Decision                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| `oracle.answer`  | Answer a plan gap or an exploration question.                                                         |
| `oracle.approve` | Approve or reject a plan revision. The wait includes the revision digest.                             |
| `oracle.accept`  | Accept or reject a run result.                                                                        |
| `oracle.triage`  | Accept or reject a claim.                                                                             |
| `oracle.permit`  | Decide a permission that an exploration or chat turn is waiting for. The default hold is 590 seconds. |

A decision command records the answer and finishes its Oracle work in the same write. A permission Stop in that write also records the tester stop or cancels the exploration or chat turn. The supervisor ends an individual tester. A whole claim uses the common end path.

The four scoped decision types use keys derived from their waits. Cancelling an active built-in AI Oracle claim leaves the wait for a person. Cancelling other work for a still-open wait requests fresh work. Failed and expired work retains its key while the wait stays open and the route stays the same. A route change cancels a live claim on the old route or releases the key of its terminal work. It requests fresh work for a still-open wait in the same write. Closing a wait withdraws its open work or releases the key of terminal work. A permission stays answerable until its original deadline if its built-in claim fails, is cancelled, or expires.

The built-in AI Oracle uses the workspace request model. Its tools read records and run the decision commands for its work type. Each decision gives a rationale and uses the claim token for its wait. For a permission, it can allow or deny one call. The first answer closes an exploration question. A refusal to answer it again names the first decision maker. A person keeps control of promotion.

The review UI dispatches Oracle work. In a headless workspace, the CLI and native record tools dispatch it after a write. The work runner dispatches follow-on work after teardown. The built-in AI Oracle makes one attempt on the route and takes no lease. Needs you shows the reason for an undecided wait. The decision and its operation log name the built-in AI Oracle as the actor. The runner records reported usage on the work, including when a person decides first.

Reconciliation derives affected waits in the write that changed them. The work key is read without parsing the body. An unreadable row retains its key. Dispatch skips unreadable rows. The inbox and Needs you show a problem for an unreadable wait. UI startup leaves an unreadable permission visible and closes healthy permissions that lost their old UI.

The assistant has no route. The review UI starts one `assistant.turn` work for each message. Up to three turns can run, in order within each chat. A turn can outlive the UI. Its claim permits operator commands. Its answer and usage are in the work log. Each tool activity line is stored once as a chat record step.

### Routes and automatic links

Settings > Services edits the `services` setting. An individual work type route wins over the route of its service.

| Consumer   | Behavior                                                                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `builtin`  | Core can start a detached runner when the type has a built-in consumer. The runner claims and starts the chosen Claude Code or Pi harness. QA defaults to this route. |
| `external` | An external consumer polls and claims. The route has a name and a private token file.                                                                                 |
| `human`    | Work waits for a person. Factory and Oracle default to this route.                                                                                                    |

A person can take or take over routed QA and Factory work. A person decides Oracle work through its decision command or the review UI. The built-in runner owns assistant work. Settings requires confirmation for a built-in Oracle route. The confirmation explains that the agent that reads target evidence also decides. Approval and acceptance use their own type routes and default to a person.

The test started explicitly with `--session` uses its host session, independent of routing. The first `explore next` claims for that host. Session calls renew the claim for `qa.sessionSeconds`, 1200 seconds by default. A take-over ends the exact marked claim through the common end path and leaves a session fence when required. An ended session can acknowledge that no marked process remains. The UI timer and recovery clear elapsed fences one session period after the stored end. Lease polling requests recovery when an elapsed fence blocks its grant. The operator can clear the fence through `work unfence`.

| Link                    | Trigger and request                                                                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reviseAfterAnswer`     | A plan gap answer requests `qa.revise`. If unapplied answers remain when the work finishes, fails, is cancelled, or expires, request one more revise. A newer answer can trigger a further request.                     |
| `fixAfterAcceptedClaim` | The first acceptance of a claim requests `factory.fix`.                                                                                                                                                                 |
| `retestAfterBuild`      | A `factory.fix` result requests an exploration for the delivered claims and a retest run with execution work for each delivered run.                                                                                    |
| `planAfterBuild`        | A `factory.build` result requests `qa.plan` for a plan in plan mode with no revision.                                                                                                                                   |
| `exploreAgain`          | A completed exploratory exploration with rules that are still unclean requests another exploration on the same instance and build. It carries the prior level, tester count, and tool rules, up to the per-build limit. |

Each link uses the normal request checks inside a savepoint in the trigger write. It records the work it requested or the reason it requested none. A refusal rolls back every request in that link, including a mixed retest. The trigger still commits. The CLI, native record tools, work runner, and review UI can start the linked built-in runners after the write.

### Transport

- The CLI and local HTTP implement the work and lease pull contract. The JSON actions live in [the action schema](../../plugin/contracts/actions.schema.json). MCP and Pi expose QA stage requests and waits through `request_work`, plus the action tools appropriate to their roles. Their tool filters hide the generic work and lease actions.
- `work next` offers work. `work claim` returns the claim token. Pass it to work and lease commands with `--token` or `CHECKMATE_WORK`. Record writes use `CHECKMATE_WORK`.
- HTTP uses `POST /api/actions/<action>` while the review UI runs. A bearer token identifies the route. An action under a claim carries its claim token in the request body. Each write checks the authenticated route name and key inside the transaction. A prepare that completes after its route loses the work returns no grant to that route.
- A read-only token directory can prevent rotation. Checkmate can still accept the old route token when rotation fails.
- The HTTP binding exposes work and lease operations. Write plan records and journal entries through the CLI or permitted record tools in the workspace.
- Unclaimed work stays in the store. A later webhook can notify a consumer to pull.

### Resources and process lifetime

A consumer asks for a lease under a live claim. Core derives the instance, build, marker, tester count, and need for prepare from the work. Core checks the claim and the deployed build after it gets the write lock. If the deployed build has changed, the lease write fails the work. An instance without a declared build uses the build that the operator specified. The grant covers the entire request or makes it wait. Requests on the same instance wait in order. A waiting claim can report progress to stay live.

- The instance records its declared slot capacity. For each grant, core takes the smallest limit from the new grant's pinned reset policy, the current profile, and the limits stored by earlier slot holds. A Factory reset or a core reset with a prepare or cleanup hook limits the instance to one slot.
- The current profile defines pooled resource requirements. At exploration request time, pools with per-tester allocation can cap the tester count by pool size. At grant time, contention waits for the full request. The grant records each resource kind’s per-tester allocation rule for the tester briefs. The grant's smallest resource `maxSeconds` caps the claim renewal.
- Core runs prepare after the grant write. One owner runs the hook and a second write records its end and the facts. The lease reply says `waiting`, `preparing`, `granted`, or `refused`.
- Exploration and execute grants prepare when the captured reset policy requires it. A plan grant can take a slot and accounts without prepare. Setup and revise acquire no lease. `run begin` and `run resume` run no prepare. On an instance with a configured slot limit, resource rule, or reset hook, a run needs a ready lease for test record writes and for `qa.execute` completion. A findings run records exploration evidence and is exempt.
- A follow-up gets its own slot and accounts after earlier cleanup. The new grant prepares fresh data and incurs its own cleanup debt. The brief resumes the tester’s session with the facts and resources of the new grant.
- The grant owes cleanup from the start. Release records the end of its leases. The slot stays held while a session fence, marked process, prepare hook, or cleanup debt remains. Before a cleanup helper starts its command, it takes the write lock and checks that it still owns the debt. Prepare and cleanup use the same bounded hook runner. At the configured deadline, Checkmate ends the command through `endHook`. Failed cleanup remains owed. Recovery ends marked claim processes through `endClaimProcesses`. A process ID by itself gives no authority to signal a process.
- Setup validates a supplied claim before it probes tool versions or reachability. Expiry settlement can occur on any mutating call, including one that then returns a refusal.

### Store and telemetry

The current workspace database uses schema version 25. It contains `work`, `work_events`, `work_event_costs`, `work_links`, `resources`, `resource_retirements`, `leases`, and `lease_events`. `operations.work_id` links record writes to their work. There is no migration from an older workspace schema.

`exploration_steps` and `turn_steps` expose every event of the respective work types. An exploration joins by `input.explorationId`. A chat turn joins by the request ID in the work's dedupe key. The record readers filter for their steps. `work_events` row IDs give the event order. `work_event_costs` records late Pi cost recovery by source operation, step, and actor.

A progress report can carry steps, one-line activity, usage, or owned process details. Only built-in consumers report processes. Activity progress is throttled per actor. `work show` gives the envelope, events, and usage. `work list --open` gives summaries.

Work receipts and run, chat, exploration, and plan totals include reported usage. Exploration totals also use record costs, including Pi costs recovered later. A built-in report that mirrors a costed record step is counted once. The exploration supervisor starts its recorder under the live claim. The recorder writes phase records, and the supervisor reports phase telemetry.

## Slice history

The following slices implemented the design. The sections above describe the current behavior.

| Slice                                                    | Implemented change                                                                                                                                                                             |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/work-store`, `services/routes`                 | Common work store and lifecycle. Service and type routes.                                                                                                                                      |
| `services/qa-explore`, `services/qa-stages`              | Exploration and follow-up work. Four QA stages replaced delegated stages.                                                                                                                      |
| `services/plan-modes`                                    | Plan mode, first-build wait, and the clean-rules promotion gate.                                                                                                                               |
| `services/session-and-assistant`, `services/events-fold` | Session claims and fences. Chat turns. Record steps moved to the work log with read views.                                                                                                     |
| `services/oracle-work`                                   | Scoped reconciliation of decision waits and Oracle permission work.                                                                                                                            |
| `services/leases`, `services/run-lease`                  | Resource grants, prepare ownership, and cleanup debt by lease. Execute prepares under its grant.                                                                                               |
| `services/factory`                                       | Build and fix receipts, instance redeployments, and Factory data hooks.                                                                                                                        |
| `services/http`, `services/human-work`                   | External HTTP polling and the review UI work pages.                                                                                                                                            |
| `services/links`                                         | Automatic links, including `reviseAfterAnswer`, with requests or refusal reasons stored in `work_links`.                                                                                       |
| Services review fixes                                    | Build-bound leases, session-fence recovery, fresh follow-up grants, bounded cleanup, and testable Factory deliveries. Oracle rerouting, permission stops, and stage and telemetry corrections. |

Schema 11 added work and leases. Schema 12 added plan modes and the exploration promotion basis. Schema 14 added instance redeployment records and removed handoffs. Schema 15 made chat turns work. Schema 16 attributed chat commands to their turn. Schema 17 folded exploration and turn events into the work log. Schema 18 added `work_links`. Schema 19 removed the stored session route option. Schema 20 added archive records and edit history for plan requests, instances, and resources. Schema 21 stores test bodies and steps and pins their environments in the run.

A webhook notifier and an external assistant request API remain separate proposals.

## Before the redesign

This inventory describes commit `52c43cd5` before the work store. Its paths and commands are historical.

### The six dispatch mechanisms

| #   | Mechanism                                                                        | Who starts the agent                                                                          | How the result comes back                                                                  |
| --- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A   | Process exploration: detached supervisor `checkmate explore drive`               | Checkmate code, `startSupervisor` `plugin/src/explorers.ts:393`                               | Files in the work folder, then `logEntries`. State in `exploration_events`.                |
| B   | Session exploration: the host session starts the `tester` and `clerk` sub-agents | The Claude Code session, on the instruction of `next_tester_steps` `plugin/src/agents.ts:536` | Answer files, then `tester_step_done` `plugin/src/agents.ts:771`.                          |
| C   | Delegated stage: `checkmate delegate <stage>`                                    | `launchWorker` `cli/src/launcher.ts:402`                                                      | The worker calls record tools. `verify` reads the operation log `cli/src/launcher.ts:624`. |
| D   | Chat turn in the review UI                                                       | `createRequester` `plugin/src/ui/requester.ts:221`                                            | Stream lines, state in `request_events`.                                                   |
| E   | Hook: a child session asks for a permission                                      | The child, `POST /hooks/permission/...` `plugin/src/ui/hooks.ts:277`                          | A held HTTP response. A person answers.                                                    |
| F   | Wait on a person or an outside party                                             | Nobody. `inbox` `plugin/src/views.ts:118` derives the wait from the records.                  | A decision command writes a `decisions` or `approvals` row.                                |

Mechanism B is already a small pull system. Checkmate writes an `action` event. The host reads it, confirms `started`, and reports `done`. Checkmate validates the answer and can ask for a repair round. The target design makes this pattern general.

### Inventory: work that goes to an AI agent

`P` = `plugin/src/`. `L` = `cli/src/launcher.ts`.

| Dispatch                            | Trigger                                                                                                                                    | Input                                                                                                            | Writes back                                                                                                           | Code                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Start exploration (supervisor)      | UI `POST /plans/:id/test` `P/ui/server.ts:1283`. UI `POST /new` `:2068`. CLI `explore start`, `test`. Tool `start_test` `P/actions.ts:77`. | Plan, build, instance, level, tester count, tool rules, model.                                                   | `explorations` row, `start` event, then the events below.                                                             | `startExploration` `P/explorers.ts:410`, `driveExploration` `:1038`, `runTest` `P/modes.ts:136` |
| Rules clerk                         | Supervisor, when the plan has no rules.                                                                                                    | `rulesPrompt` `P/briefs.ts:170`: objective and sources.                                                          | `plan_rules` (origin `derived`) after `checkedRules` `P/rules.ts:115`. Event `rules`.                                 | `deriveRules` `P/explorers.ts:873`                                                              |
| Explorer: study turn, test turn     | Supervisor. `Promise.all` over 1 to 10 testers.                                                                                            | `explorerBrief` `P/briefs.ts:256`. Work folder, tool session, data prefix, tester environment, MCP tool servers. | `plan.md`, `questions.md`, `report.md` in the work folder. Events `launch`, `turn`, `child`, `activity`, `end`.       | `launchExplorers` `P/explorers.ts:664`, `launchChild` `P/sessions.ts:571`                       |
| Recorder                            | Supervisor after each tester. CLI `record`.                                                                                                | `recorderPrompt` `P/briefs.ts:125`. A fork of the tester session.                                                | `journal_entries` after `checkedEntry`. One repair round. Event `record`.                                             | `recordSession` `P/recorder.ts:320`, `logEntries` `P/journal.ts:556`                            |
| Merger                              | Supervisor after the recorders.                                                                                                            | `mergerPrompt` `P/briefs.ts:372`.                                                                                | Journal entries as `qa:merge`. Event `merge`.                                                                         | `mergeReports` `P/explorers.ts:819`                                                             |
| Verifier                            | Supervisor, when the level asks for it.                                                                                                    | `verifierBrief` `P/briefs.ts:447`. Own tool session and data prefix.                                             | Observations that confirm or refute a claim, as `qa:verify`. Event `verify`.                                          | `verifyClaims` `P/explorers.ts:963`                                                             |
| Follow-up                           | UI `POST /plans/:id/follow` `P/ui/server.ts:1341`. CLI `explore follow`. Tool `follow_test`.                                               | `followBrief` `P/briefs.ts:198`: the oracle answers not yet tested. Resumes the tester session.                  | `follow-up-report.md`. Events `follow`, `follow-turn`, `followed`.                                                    | `startFollow` `P/explorers.ts:1221`, `driveFollow` `:1306`                                      |
| Session tester (`checkmate:tester`) | Skill `test` step: "Dispatch all returned actions using the Agent tool" `plugin/skills/test/SKILL.md:17`.                                  | Task file: `task-study.md`, `task-test.md`, `task-record.md`, `task-follow.md`. Prompt "Read the task file".     | `report.md`, `entries.json`. `tester_step_done` validates and logs.                                                   | `testerAction` `P/agents.ts:146`, `verifyAction` `:279`, `stepDone` `:771`                      |
| Session clerk (`checkmate:clerk`)   | Same skill step, for `rules` and `merge`.                                                                                                  | Task file and the name of the answer file.                                                                       | `rules/answer.json`, `merge/answer.json`. Checked by `checkedRules` and `logMerge`.                                   | `rulesAction` `P/agents.ts:226`, `mergeAction` `:249`                                           |
| `delegate setup`                    | Skill `setup` for a custom target. Tool `delegate_work`. CLI.                                                                              | `stagePrompt` `L:665`. Role tools: `show_target`.                                                                | `target save`. Verified by `verifiedBy` `L:147`.                                                                      | `delegate` `L:1369`                                                                             |
| `delegate plan` (planner)           | Skill `plan`. Tool `delegate_work` `P/action-tools.ts:244`. CLI.                                                                           | Plan request, sources, target profile. Up to 3 rounds with the refusal reasons.                                  | `plan save` (revision 1).                                                                                             | `delegate` `L:1369`, `roles` `P/action-tools.ts:36`                                             |
| `delegate revise` (planner)         | Skill `revise`. CLI. Automatic after `answer_gap` `P/action-tools.ts:276`.                                                                 | Pending decisions, checks to migrate.                                                                            | `plan revise` (next revision).                                                                                        | `delegate` `L:1369`                                                                             |
| `delegate execute`                  | Skill `execute` after `run begin` or `run resume`. CLI.                                                                                    | One worker for each test, one at a time. Test, open rejections, facts of the prepare hook, tester environment.   | `run check`, `run close`, `run finding`, `run gap`. The launcher calls `finishRun`. Attempt record with models, cost. | `delegateByTest` `L:1212`, `recordAttempt` `L:834`                                              |
| Probe                               | End of `delegate execute`, when time is left and the run is not permanent.                                                                 | `probePrompt` `L:956`.                                                                                           | `run finding`.                                                                                                        | `L:1306`                                                                                        |
| `delegate spec`                     | CLI, factory Mode 1 `docs/factory.md:86`.                                                                                                  | Sources, plan revision, applied answers. No tools.                                                               | `spec finding`, `spec review` as `checkmate:spec`. Each quote must be in its source.                                  | `cli/src/spec.ts:29`                                                                            |
| Chat turn                           | UI `POST /chats`, `/chats/:id/turns`, `/requests` `P/ui/server.ts:1605`, `:1665`.                                                          | The text, the plan context, recent turns. `read` and `bash` tools with a command allow-list.                     | `requests`, `request_events`. The agent runs CLI commands.                                                            | `P/ui/requester.ts:221`, `P/requests.ts:144`                                                    |
| Pi skill                            | Pi command `checkmate` `plugin/pi/checkmate.mjs:88`.                                                                                       | The same action tools, in-process `plugin/pi/checkmate-tools.mjs:5`.                                             | The same records. Pi has no sub-agents: it uses `delegate_work` and `start_test`.                                     | `plugin/pi/skills/checkmate/SKILL.md:17`                                                        |

The skills `status`, `report`, and `ui` only read or export. They dispatch nothing and need no event.

`run begin` starts no agent. It runs the gate, runs the prepare hook, and writes the `runs` row (`beginRun` `P/runs.ts:335`). The dispatch is the `delegate execute` that follows it.

### Inventory: waits on a person or an outside party

| Wait                             | Trigger                                                                   | Who acts today                                           | Answer recorded by                                                       | Code                                                            |
| -------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Open gap or exploration question | A plan revision or a journal `question` entry.                            | Oracle, in the UI or with `gap answer`.                  | `answerGap` `P/plans.ts:983`: `decisions` row or `answer` journal entry. | `P/ui/server.ts:849`, `:923`                                    |
| Plan approval                    | A revision when the profile has `approvals.plan = required`.              | Oracle.                                                  | `approvePlan` `P/plans.ts:1435`: `approvals` row.                        | `P/ui/server.ts:2222`                                           |
| Result acceptance                | A finished run when `approvals.result = required`.                        | Oracle.                                                  | `acceptResult` `P/runs.ts:1394`.                                         | `P/ui/server.ts:2250`                                           |
| Claim triage                     | A claim in the state `suspected` or `unresolved`.                         | Oracle.                                                  | `decideClaim` `P/journal.ts:1109`.                                       | `P/ui/server.ts:966`                                            |
| Permission request               | A child session wants a tool that its rules do not allow.                 | A person in the UI, or `explore permit`. Held for 590 s. | `decidePermission` `P/permissions.ts:380`.                               | `requestPermission` `P/permissions.ts:290`, `P/ui/hooks.ts:178` |
| Paused session test              | The host session calls `pause_test`.                                      | Oracle.                                                  | Event `pause` with `waitsOn: 'oracle'` `P/agents.ts:484`.                | `plugin/skills/test/SKILL.md:19`                                |
| Defects open                     | Loop state `defects_open`, `waitsOn = factory` `P/views.ts:923`, `:1194`. | Factory: "Build a fix, then `run begin --retest-of`".    | `claim handoff` writes a `handoffs` row `P/journal.ts:1058`.             | `P/ui/server.ts:1129`                                           |
| Instance for a build             | `run begin` or `explore start` needs an active instance.                  | Factory or a person: `target instance add`.              | `instances` row `P/targets.ts:419`.                                      | `runInstance` `P/targets.ts:700`                                |
| Data reset and cleanup           | Before a run or an exploration, and at its end.                           | A shell command of the profile.                          | `runPrepareHookAsync` `P/resets.ts:115`. Output becomes facts.           | `docs/factory.md:389`                                           |
| Plan request without a plan      | `plan open`.                                                              | Planner (`Role` `P/views.ts:375`).                       | `plan save`.                                                             | `inbox` `P/views.ts:118`                                        |

### Gaps in the old design

- **No common record of a dispatch.** State is in three tables with the same shape: `exploration_events`, `request_events`, and the `delegate` rows of `operations`.
- **No way for an outside system to take work.** An outside system can start work with the CLI. It cannot receive it.
- **No concurrency control on an instance.** `runOverlapWarnings` `P/runs.ts:316` only warns. Two runs on one instance with a reset command can erase the data of each other. There is no account pool: the policy text names the users, and each tester reads it.
- **Recovery is written three times**: `recoverWorkers` `P/explorers.ts:1509`, `staleRequests` `P/requests.ts:644`, and `run resume`.
