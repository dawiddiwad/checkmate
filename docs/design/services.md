# Design: services and work events

Status: accepted by the owner on 2026-12-05. Section 5 lists each decision. No question is open.
Base branch: `feature/services`. Line numbers refer to commit `52c43cd5`.

## Summary

- Today Checkmate starts AI work in six different ways. Each way has its own trigger, its own log, and its own recovery code.
- There is one mechanism. Each dispatch becomes **work**: one `requested` event in the store. A **service** claims the work, reports progress, and finishes it.
- There are three services: **QA**, **Factory**, and **Oracle**. The planner role goes away. QA writes the rules and the tests.
- The chat is not a service. It is the **assistant** of Checkmate: a built-in agent that core owns. Its turns are work too, so they have the same record and the same recovery.
- A plan has one of two **modes**, and the Oracle chooses: exploratory (the default) or plan. No work reviews a ticket before a build exists.
- Nothing requests the next work automatically by default. Each automatic link is a setting that the user turns on.
- A **route** says who does the work of a service: a built-in agent (Claude Code or Pi), an external system, or a person in the review UI. A person can take any work.
- Services **pull** work. They use one contract through the CLI, the MCP server, or a local HTTP endpoint. Checkmate needs no daemon and stores no secret. A webhook can come later as a notification on top of the same calls.
- **Factory** is the development service. It receives findings, builds and fixes the product, and delivers a new build to retest.
- Checkmate core grants **leases** on resources (an instance slot, a test account). A service asks core for a lease. A lease lives as long as the claim of its work.
- Records keep their current gates. A service writes records with the current commands. The `result` event is a receipt that Checkmate verifies. It is not the payload.

```mermaid
flowchart LR
  subgraph core[Checkmate core]
    store[(SQLite store<br/>work, work_events, leases)]
    gates[Contracts and gates]
  end
  ui[Review UI] -->|requested| store
  cli[CLI and pipelines] -->|requested| store
  store -->|qa.*| qa[QA service]
  store -->|factory.*| factory[Factory service]
  store -->|oracle.*| oracle[Oracle service]
  qa -->|progress, records, result| gates
  factory -->|progress, result| gates
  oracle -->|decisions| gates
  gates --> store
  qa -.->|lease request| store
  qa -.->|oracle.answer, oracle.permit| store
  ui -->|assistant.turn| assistant[Assistant<br/>built in, owned by core]
  assistant -->|commands| gates
```

## 1. Current state map

### 1.1 The six dispatch mechanisms

| #   | Mechanism                                                                        | Who starts the agent                                                                          | How the result comes back                                                                  |
| --- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A   | Process exploration: detached supervisor `checkmate explore drive`               | Checkmate code, `startSupervisor` `plugin/src/explorers.ts:393`                               | Files in the work folder, then `logEntries`. State in `exploration_events`.                |
| B   | Session exploration: the host session starts the `tester` and `clerk` sub-agents | The Claude Code session, on the instruction of `next_tester_steps` `plugin/src/agents.ts:536` | Answer files, then `tester_step_done` `plugin/src/agents.ts:771`.                          |
| C   | Delegated stage: `checkmate delegate <stage>`                                    | `launchWorker` `cli/src/launcher.ts:402`                                                      | The worker calls record tools. `verify` reads the operation log `cli/src/launcher.ts:624`. |
| D   | Chat turn in the review UI                                                       | `createRequester` `plugin/src/ui/requester.ts:221`                                            | Stream lines, state in `request_events`.                                                   |
| E   | Hook: a child session asks for a permission                                      | The child, `POST /hooks/permission/...` `plugin/src/ui/hooks.ts:277`                          | A held HTTP response. A person answers.                                                    |
| F   | Wait on a person or an outside party                                             | Nobody. `inbox` `plugin/src/views.ts:118` derives the wait from the records.                  | A decision command writes a `decisions` or `approvals` row.                                |

Mechanism B is already a small pull system. Checkmate writes an `action` event. The host reads it, confirms `started`, and reports `done`. Checkmate validates the answer and can ask for a repair round. The target design makes this pattern general.

### 1.2 Inventory: work that goes to an AI agent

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

`run begin` starts no agent. It runs the gate, runs the prepare hook, and writes the `runs` row (`beginRun` `P/runs.ts:335`). As built in `services/run-lease`, it runs no prepare hook: the grant of the `qa.execute` lease does. The dispatch is the `delegate execute` that follows it.

### 1.3 Inventory: waits on a person or an outside party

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

### 1.4 What is missing today

- **No common record of a dispatch.** State is in three tables with the same shape: `exploration_events`, `request_events`, and the `delegate` rows of `operations`.
- **No way for an outside system to take work.** An outside system can start work with the CLI. It cannot receive it.
- **No concurrency control on an instance.** `runOverlapWarnings` `P/runs.ts:316` only warns. Two runs on one instance with a reset command can erase the data of each other. There is no account pool: the policy text names the users, and each tester reads it.
- **Recovery is written three times**: `recoverWorkers` `P/explorers.ts:1509`, `staleRequests` `P/requests.ts:644`, and `run resume`.

## 2. Target design

### 2.1 Vocabulary

| Term          | Meaning                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Work**      | One unit that Checkmate hands to a service. It has a `workId` and a type, for example `qa.explore`.                  |
| **Event**     | One immutable row about a work: `requested`, `claimed`, `progress`, `result`, `failed`, `expired`, `cancelled`.      |
| **Service**   | An owner of work types that a route can send to a consumer: `qa`, `factory`, `oracle`.                               |
| **Assistant** | The built-in agent of Checkmate that a person talks to. Core owns its work type, `assistant.turn`. No route applies. |
| **Route**     | The workspace setting that names the consumer of a service or of one work type.                                      |
| **Consumer**  | The party that claims work: a built-in agent, an external system, or a person.                                       |
| **Claim**     | The right of one consumer to do one work. It has a token and an expiry time. Progress renews it.                     |
| **Lease**     | The right of one work to use one resource. It lives as long as the claim.                                            |

"Request" stays the word for a chat turn, a plan request, and a target request. "Action" stays the word for an action tool.

### 2.2 Event model

**Envelope** of a work. It is the body of the `requested` event and never changes.

```json
{
	"workId": "01JEXAMPLE0000000000000000",
	"type": "qa.explore",
	"subject": "SHOP-12",
	"input": {
		"explorationId": "x-4",
		"build": "shop-build-2",
		"instance": "staging",
		"level": "standard",
		"testers": 2
	},
	"cause": null,
	"dedupeKey": "qa.explore:SHOP-12:shop-build-2",
	"requestedBy": "dawid",
	"requestedAt": "2026-12-05T10:00:00.000Z",
	"deadlineSeconds": 3600,
	"attempts": 2
}
```

- `subject` is the plan, run, exploration, or target ID, with no prefix: `SHOP-12`. The operation log has prefixed subjects for the records (`plan:SHOP-12`, `exploration:x-4`). The operations of a work command carry the work ID and the plain subject. So a page that follows `plan:SHOP-12` does not refresh from a work event alone. Until slice 7, the exploration events refresh the page. Slice 7 decides how a page follows work events: a prefixed subject, or a subscription to the work ID. As built in slice 7, a work write carries `work:<workId>`, and `work:<kind>:<id>` for its subject and for each record that its input names. The review UI matches `work:plan:SHOP-12` to a page that follows `plan:SHOP-12`. A work write never carries `plan:SHOP-12`, so it does not change the basis of a promotion.
- `input` has one JSON Schema for each type in `plugin/contracts/`. It holds IDs and options. A consumer reads the records with the read tools. This keeps the event small and the record the single source.
- The `work` row keeps the SHA-256 digest of this body.
- `cause` is the `workId` that led to this work. Example: a `qa.explore` work causes an `oracle.permit` work.
- The example shows the general envelope. A `qa.explore` or `qa.follow` request has `attempts: 1` and `deadlineSeconds: null`. A second attempt would repeat a paid exploration that nobody asked for, and the exploration record cannot tell two attempts apart. An expired claim leaves the work `expired`. A person starts a new test. A live claim covers a crash, and a person can cancel work that nobody claims, so no deadline is needed.

**Lifecycle.** State is derived from the events and the clock. No status column exists, as for runs today.

```mermaid
stateDiagram-v2
  [*] --> requested
  requested --> claimed: claim
  claimed --> claimed: progress (renews the claim)
  claimed --> result: finish, checks pass
  claimed --> claimed: finish refused (repair)
  claimed --> failed: fail
  claimed --> requested: requeued (claim expired with an attempt left, taken over, or given back)
  claimed --> expired: claim expired, no attempt left
  requested --> expired: deadline passed
  requested --> cancelled: a person stops it
  claimed --> cancelled: a person stops it
  result --> [*]
  failed --> [*]
  expired --> [*]
  cancelled --> [*]
```

| Event        | Written by                                                                                | Content                                                                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `requested`  | Core, from a UI or CLI action, from another work, or from a link that is on (2.4).        | The envelope.                                                                                                                                                                  |
| `requeued`   | Core.                                                                                     | The claim that expired, a live claim that a person takes over (cause `taken_over`), or a claim that its consumer gives back (cause `released`). The work can be claimed again. |
| `claimed`    | Core, on a claim call.                                                                    | Consumer name, kind (`builtin`, `external`, `human`), attempt number, `expiresAt`.                                                                                             |
| `progress`   | The consumer.                                                                             | Telemetry, see 2.8. Each one moves `expiresAt`.                                                                                                                                |
| `result`     | Core, after the completion check.                                                         | The verified reply: status, the record IDs and digests that the work made.                                                                                                     |
| `failed`     | The consumer, or core.                                                                    | A cause from a fixed list (`agent_unavailable`, `tool_unavailable`, `resource_unavailable`, `refused`, `deadline`) and reasons.                                                |
| `expired`    | Core.                                                                                     | Which limit passed: the claim or the deadline.                                                                                                                                 |
| `cancelled`  | Core, on a stop by a person, or when an oracle wait ends with no decision under the work. | Actor and reason. A cancelled claim cannot write records.                                                                                                                      |
| `wait_ended` | Core.                                                                                     | Only on a failed or expired oracle work. Its wait ended. The state of the work does not change.                                                                                |

**Expiry needs no daemon.** A claim whose `expiresAt` is in the past is expired when it is read. `settleWork` writes the `expired` event and releases the leases. It runs at the start of each work command and in the 1-second timer that the UI server already has (`P/ui/server.ts`, supervisor watch). `settleEnded` does the same thing for runs today.

**Idempotency.**

| Step     | Rule                                                                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Request  | `dedupeKey` is unique among the works of one type that are not finished. A second request with the same key returns the first work with `recorded: false`. This replaces the `runningOf(planId)` guard. |
| Claim    | One `BEGIN IMMEDIATE` transaction. One live claim for each work. The reply gives a random claim token. The store keeps only its digest, and the operation log does not get the token.                   |
| Progress | Each has a `seq` number for its claim. A repeated `seq` is ignored.                                                                                                                                     |
| Records  | Each record command already refuses a duplicate or returns `recorded: false`. It now also needs the live claim token.                                                                                   |
| Finish   | One terminal event for each work. A repeated finish with the same token returns the stored reply. A finish with an old token is refused.                                                                |

**How a result is validated and recorded.** The rule of today stays: Checkmate does not believe the reply of a worker. It reads its own record (`verify` `L:624`).

1. The consumer writes records with the current commands and tools: `plan save`, `explore log`, `run check`, `run close`, `gap answer`. Each call carries the claim token (`CHECKMATE_WORK` in the environment, `--work`, or the HTTP header). The contracts, the gates, and the refusals do not change.
2. Each operation row gets the `work_id`. The role of the work type limits the tools, as `roles` in `P/action-tools.ts:36` does today with `CHECKMATE_TOOL_ROLE`.
3. The consumer calls `finish`. Core runs the completion check of the type. A refusal returns the reasons and the claim stays open, so the consumer can repair. This is the repair round of today.
4. When the check passes, core runs the deterministic steps of the type, releases the leases, and writes `result` in the same transaction. For `qa.explore` the step is the `done` event of the exploration. `firstRevision` and the findings run are not in this transaction: each is several write transactions today (`plan save`, the harvest, `run begin`, checks, `run finish`). The built-in consumer runs them under its claim before it calls `finish`, so each of their operations has the `work_id`. A consumer that is not built in does not get them. A later slice can make them one transaction and move them into the finish.

| Type                                 | Completion check (from the code of today)                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qa.setup`                           | A `target save` under this work that was not refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `qa.plan`                            | A `plan save` under this work, revision 1 exists, and each requirement has a test or an open gap.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `qa.revise`                          | A `plan revise` under this work, and `reviseNeeded` is false.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `qa.explore`                         | At least one accepted journal entry under this work, or a stated reason for none. The plan has rules, unless it has no source that Checkmate can read: such a plan can finish with no rules.                                                                                                                                                                                                                                                                                                              |
| `qa.follow`                          | The follow-up has at least one journal entry under this work, or a stated reason. The check is for the work as a whole: a journal entry has no link to an answer.                                                                                                                                                                                                                                                                                                                                         |
| `qa.execute`                         | The run is in the attempt of the request. Each selected test has an outcome that was written under the work, or that the run had at the request. Core then finishes the run in the finish transaction.                                                                                                                                                                                                                                                                                                    |
| `factory.build`, `factory.fix`       | The reply has a build ID that the plan has not tested, and an instance that passes `instanceCheck`. As built in slice 10: the build is new, so no instance of the target serves it or served it, and for `factory.build` with a named build the reply has that build. The instance is new and passes all checks of `target instance add` (`checkedInstance`), or it is a redeploy of an active instance with the same values that no test uses. Core then records the delivery in the finish transaction. |
| `factory.prepare`, `factory.cleanup` | The reply has the status and, for prepare, the facts. As built in slice 10: a `completed` prepare needs `facts` (at most 8192 characters, can be empty), and a `failed` prepare needs `reason`. A cleanup reply is `completed` only. The finish changes no lease.                                                                                                                                                                                                                                         |
| `assistant.turn`                     | The reply has the answer text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `oracle.*`                           | The decision command writes `result` in its own operation. `finish_work` alone is refused and names the command.                                                                                                                                                                                                                                                                                                                                                                                          |

### 2.3 The three services and the assistant

```mermaid
flowchart TB
  subgraph QA
    q1[qa.setup] --- q2[qa.explore] --- q3[qa.follow]
    q4[qa.plan] --- q5[qa.revise] --- q6[qa.execute]
  end
  subgraph Factory
    f1[factory.build] --- f2[factory.fix]
    f3[factory.prepare] --- f4[factory.cleanup]
  end
  subgraph Oracle
    o1[oracle.answer] --- o2[oracle.approve] --- o3[oracle.accept] --- o4[oracle.triage] --- o5[oracle.permit]
  end
  subgraph Core[Core, not routed]
    a1[assistant.turn]
  end
```

**QA** tests. It owns the rules, the tests, the observations, and the evidence.

| Type         | Replaces today                                            | Consumes                                                                                 | Emits while it works                                                                                    |
| ------------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `qa.setup`   | `delegate setup`                                          | Target request.                                                                          | Profile revision.                                                                                       |
| `qa.plan`    | `delegate plan` (planner). Plan mode only, after a build. | Plan request, sources, the build and its instance, and all context that the harness has. | Lease requests, rules, tests, gaps, claims for immediate defects. Each open gap causes `oracle.answer`. |
| `qa.revise`  | `delegate revise` (planner)                               | Pending oracle decisions.                                                                | Next plan revision.                                                                                     |
| `qa.explore` | `explore start`, `test`, `start_test`, the UI buttons     | Plan, build, instance, level.                                                            | Lease requests, journal entries, `oracle.permit`, `oracle.answer`.                                      |
| `qa.follow`  | `explore follow`, `follow_test`                           | Oracle answers not yet tested.                                                           | Journal entries.                                                                                        |
| `qa.execute` | `delegate execute` and the probe                          | A started run.                                                                           | Lease requests, checks, outcomes, findings, run gaps.                                                   |

**Where the planner duties go.**

| Planner duty today                                                    | New home                                                                                                                                                 |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Derive the rules of a plan (rules clerk)                              | Exploratory mode: inside `qa.explore`, from the sources and from what the exploration found. Plan mode: inside `qa.plan`. `plan_rules` stays the record. |
| Write tests, assertions, and gaps before a build                      | Removed. Plan mode writes them after the build (`qa.plan`). Exploratory mode gets them from explorations.                                                |
| Apply oracle answers in a new revision                                | `qa.revise`. A person, a skill, or a pipeline requests it. Or the link `reviseAfterAnswer` when it is on (2.4).                                          |
| Review a ticket before a build (`delegate spec`, the `spec` commands) | Removed. See "Plan modes".                                                                                                                               |
| First revision from an exploration (`firstRevision`)                  | Deterministic step that the built-in consumer of `qa.explore` runs under its claim before it finishes (2.2, step 4). No agent.                           |
| `Role` value `planner` in `P/views.ts:375`                            | Removed. `needs_plan` and `needs_revision` wait on `qa`.                                                                                                 |
| Skills `plan` and `revise`, actor `claude:plan`                       | Removed as skills. Their worker instructions become the briefs of `qa.plan` and `qa.revise`.                                                             |

**Plan modes.** A plan has a mode. The Oracle chooses it for each plan. The owner settled this.

| Mode                    | When work starts                                                                                                                                   | How the rules and the permanent tests come                                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exploratory` (default) | At once, on the target as it is or on the default build. It does not wait for a first build, unless a build is named and the profile says to wait. | `qa.explore` sets the rules from what it finds. A person requests more explorations until the rules are clean for the build. Then the Oracle promotes them to permanent tests.  |
| `plan`                  | After a build exists. With no build, the plan waits on Factory (`factory.build`).                                                                  | `qa.plan` writes the rules and the tests from all context that the harness has. It can raise questions, gaps, and immediate defects. The run and the promotion follow as today. |

How this fits the record:

- **The mode is a field of the plan request**: `mode: exploratory | plan`. `plan open --mode` and the new-change form of the UI set it. The default is `exploratory`.
- **The choice is an Oracle decision, and it needs no work type.** A default exists, so nothing waits for it. The Oracle changes it with a command, `plan mode <planId> <mode>`, which writes a decision row. Nobody dispatches this command, as for promotion. It is guarded as promotion is.
- **Reading that this design assumes.** The owner wrote "if no build is given or the policy says it should now wait for the first build". This design reads "now" as "not". The policy is one new profile field, `startup.waitForBuild` (default `false`). When it is `true` and the request names a build that has no instance, an exploratory plan also waits on Factory.
- **"Clean rules" is a gate that core computes**, in the same place as the promotion gate of today (`P/promotion.ts`). The rules are clean for a build when the latest exploration on that build left no open claim, question, or gap, and each rule has a test and a verdict with evidence. The status shows what is not clean. Promotion from an exploratory plan uses this gate. It does not need a separate run that covers each test.
- **The loop is not automatic by default.** The link `exploreAgain` (2.4) requests the next exploration when the rules are not clean. It has a required limit on the number of explorations. As built in `services/links`, the link is off by default: then a person requests each exploration.
- **Immediate defects in plan mode** become claims, the same record that an exploration makes. The Oracle triages them with `oracle.triage`.
- **Vocabulary.** The word "mode" has two other uses today: the `test` command has `auto | exploratory | regression`, and an exploration has `exploratory | regression`. They say how one exploration runs. The plan mode says how the plan gets its rules. The values do not conflict: both modes of a plan run exploratory and regression explorations. Slice 5 renames the option of the `test` command if the two words confuse a reader.

**What goes away: review of a ticket before a build.** Neither mode has it. `qa.review` is removed from this design. `delegate spec`, the `spec finding`, `spec review`, `spec status`, and `spec handoff` commands, `cli/src/spec.ts`, and `P/spec.ts` are removed. Mode 1 of `docs/factory.md` is deleted. That document then describes the two plan modes and permanent runs.

Consequence that the owner should know: for a product with no running instance, no question about the ticket reaches the Oracle before Factory has built something. A person can still talk to the assistant about the ticket, and an exploratory plan can explore the product as it is before the change.

**Factory** is the development service. It builds and fixes the product under test. It receives findings and delivers new builds to retest. The owner settled this meaning. It matches the codebase: "Checks out code, builds it, starts and resets the application, and fixes defects" (`docs/factory.md:9`), `startup.owner: factory` in the profile, and `waitsOn = factory` for `defects_open`.

| Type            | Replaces today                                                           | Input                                                     | Reply                                                        |
| --------------- | ------------------------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------ |
| `factory.build` | A person builds, starts the application, and runs `target instance add`. | Target, plan, and the source revision or ticket to build. | A build ID and a running instance: entries and environment.  |
| `factory.fix`   | `claim handoff`, `defects.txt`, and the `defects_open` wait.             | The accepted claims and failed tests with their evidence. | A new build ID and its instance, or a refusal with a reason. |

Core records the reply with the commands of today: it adds the instance and the build of the plan. The loop state then becomes `needs_retest`, which waits on QA. Core requests the retest only when the link `retestAfterBuild` is on (2.4).

As built in slice 10, the input and the reply differ from this table:

- The input of `factory.build` is `planId`, `targetId`, `build` (or null), and `source` (a text, or null).
- The input of `factory.fix` is `planId`, `targetId`, `claimIds`, and `runIds`. It names the claims and the runs. It does not copy their evidence: Factory reads it from the record.
- The reply of both is `build`, `instanceId`, and `instance`. `instance` is necessary only for a new instance. The build is new for the target. The instance is new, or it is a redeploy of an active instance. There is no refusal reply. A Factory that cannot deliver fails the work.
- Core records the delivery in the finish transaction, not with the commands: a new instance, or one `instance_builds` row for a redeploy. A delivery retires no instance. Core requests the retest only when `retestAfterBuild` is on.

Factory does not grant resources. Core does that with leases (2.6). By default core also resets the test data. A target can give that work to Factory:

| Type              | When                                                                  | Input                                   | Reply                                              |
| ----------------- | --------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------- |
| `factory.prepare` | At the grant of a lease, when the profile has `reset.owner: factory`. | Instance, marker, the leased resources. | Facts for the testers (user names, record IDs).    |
| `factory.cleanup` | At the release of a lease, same condition.                            | Instance, marker.                       | Completed or failed. It does not change a verdict. |

As built in slice 10: both inputs also name the slot lease (`leaseId`) and the target. The reply of `factory.prepare` is a status, `completed` with the facts or `failed` with a reason. The reply of `factory.cleanup` is `completed` only: a cleanup that failed fails the work. `factory.cleanup` is not requested at the release itself: core requests it after the release, when the lease is no longer in use, from the recovery entry points and the timer of the UI server.

**Oracle** decides. It owns scope, answers, approvals, acceptance, and permissions.

| Type             | Replaces today                           | Finished by                       |
| ---------------- | ---------------------------------------- | --------------------------------- |
| `oracle.answer`  | An open gap or question in the inbox.    | `gap answer`.                     |
| `oracle.approve` | A plan revision that waits for approval. | `plan approve`, `plan reject`.    |
| `oracle.accept`  | A result that waits for acceptance.      | `result accept`, `result reject`. |
| `oracle.triage`  | A suspected or unresolved claim.         | `claim accept`, `claim reject`.   |
| `oracle.permit`  | A permission request of a child session. | `explore permit`. Short deadline. |

Core writes the oracle work in the same transaction as the record that creates the wait. The decision command finishes it. Only these five waits are oracle work. A paused session test keeps its operator path, and planner requests and setup requests keep their own lists. A rejected plan revision is a finished decision and has no oracle work. The plan page and `status` keep the rejection, its rationale, and the `plan edit` step that a person starts. A decision with no claim token takes the work as a person and takes over a live claim. The claim token of an oracle work decides only the wait of that work, in every state of the other work. Each decision command checks this in its write before it records the decision. The key of an oracle work is its type and a digest of the identity fields of the wait. `oracle.permit` is not requested again after its deadline. A failed or expired oracle work is not requested again and stays with a person. When its wait ends, core adds the event `wait_ended` to it, so the same wait that opens again later gets new work. The inbox reads the waits with their oracle work. A plan whose waits cannot be read does not block the writes of other plans, and the inbox shows it as a problem. Promotion and scope changes stay commands that the oracle starts. Nobody dispatches them.

**Who can be the Oracle** is a setting (2.4):

- The default consumer is a person. A route can send oracle work to an external system.
- `oracle.approve` and `oracle.accept` are **guarded**. The route of the service does not apply to them. The operator or the chat assistant can decide them directly. A non-human consumer of either work type can decide it only when its own route names that consumer. The command `plan promote` is also guarded. It has no route. The operator or the chat assistant can run it.
- A built-in agent can be the oracle when the user chooses it. The Settings page and the `services` setting then show this disclaimer, and the user must confirm it: "With a built-in AI oracle, the rule that target content cannot authorize a change has no guard. The agent that reads the target also decides."
- Each oracle decision keeps the actor and the consumer kind in its record, so a report can show which decisions an agent made.

**The assistant** is the chat. It is the built-in agent of Checkmate that helps a person understand the situation, act on it, and describe it. Core owns it. It is not a service and has no route.

- **A turn is work.** Each turn is one `assistant.turn` work with the chat as its subject. The UI requests it. The built-in assistant runner claims it, reports activity and usage, and finishes it with the answer. A turn is the only way to start the assistant, so no path starts an agent without an event.
- **Recovery is the common one.** A runner that stops lets its claim expire. A turn has one attempt: core does not run it again, because a second run could repeat a command. The turn becomes `expired`, and the chat shows it as interrupted. The `staleRequests` code and the in-memory queue of `P/ui/requester.ts` go away. The limits "3 turns at one time, one for each chat" become a rule of the runner when it claims.
- **What it can do.** It runs the operator’s commands directly. Its writes are normal operations with the `work_id` of the turn, so “Saved this turn” reads the operation log.
- **Ready to expose later.** An outside agent would be a requester and not a consumer: it requests an `assistant.turn` and reads the result with the same work calls. Nothing in the model needs to change for that. It needs a token for requesters and a decision on what an outside requester can ask for. That is a later slice and is not in the first release.

### 2.4 Configuration and routes

One workspace setting, `services`, in `workspace_settings`. The Settings page edits it.

```json
{
	"qa": { "consumer": "builtin", "harness": "claude", "claimSeconds": 120 },
	"factory": { "consumer": "human", "claimSeconds": 28800 },
	"oracle": { "consumer": "human" },
	"types": {
		"qa.execute": { "consumer": "external", "name": "ci-runner" },
		"factory.fix": { "consumer": "external", "name": "dev-agents" },
		"oracle.answer": { "consumer": "builtin", "harness": "claude", "confirmed": "ai-oracle" }
	},
	"next": {
		"reviseAfterAnswer": false,
		"fixAfterAcceptedClaim": false,
		"retestAfterBuild": false,
		"planAfterBuild": false,
		"exploreAgain": { "on": false, "maxExplorations": 3 }
	}
}
```

| Consumer   | What happens after `requested`                                                                                                                        | Today                                             |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `builtin`  | Core starts a detached runner, `checkmate work run <workId>`. The runner claims the work as any consumer does, starts Claude Code or Pi, and reports. | `startSupervisor`, `launchWorker`, the requester. |
| `session`  | The host session takes the work with the action tools and starts the `tester` and `clerk` sub-agents.                                                 | `next_tester_steps` (mechanism B).                |
| `external` | Nothing. The external system polls and claims. Its token is in `.checkmate/` with mode 0600, as the hook token is.                                    | Not possible.                                     |
| `human`    | Nothing. The work shows in the review UI. A person takes it, does it with the UI or the CLI, and finishes it.                                         | The inbox, for oracle decisions only.             |

Rules:

- A type route wins over its service route. The defaults: QA `builtin`, Factory `human`, Oracle `human`.
- A built-in oracle route needs `confirmed`. Core refuses it without that field. Guarded oracle types take only a type route (2.3).
- `assistant.turn` has no route. Core refuses a route for it.
- **A person can take any work** that has no live claim, whatever its route says. The UI shows "Take this work". A person can also cancel a claim and take the work over. For oracle work, the decision itself takes it over. This is how "leave some or all to humans" works without a second code path. The take and the take over are one write each (`takeWork`). A take over names the claim that it replaces, so a stale page cannot end a newer claim. A person gives work back with `releaseWork`. See the attempt rule below.
- **Attempt rule.** Each claim has a number, and the numbers only go up. `attempts` in the envelope is the number of claims that the work can use. A claim that a person takes over, and a claim that its consumer gives back, does not use an attempt: nobody lost that work. A claim that expires uses its attempt. When a claim expires and the work has used all its attempts, the work ends as `expired`. Core never starts an interrupted claim again without an attempt left, so one-attempt work such as `qa.explore` is not repeated automatically. Example for one-attempt work: the runner holds claim 1, a person takes it over (claim 2, one attempt used), gives it back, and the runner claims again (claim 3, one attempt used). If claim 3 expires, the work ends.
- **A take over ends the right of the earlier holder at once.** Each write of the earlier holder is refused from the write of the take over, because each write checks its claim after the write lock. The processes of the earlier holder are a different matter. A built-in runner sees the lost claim at its next check and ends its consumer. Core does not end those processes in this slice. Until the runner process of an earlier claim has ended, the work page warns the person, does not offer Finish, and core starts no new runner for the work (`earlierRunner` in `work.ts` reads the runner markers). The exploration slice owns the teardown of the tester processes. When it lands, its teardown runs inside that runner, so this gate covers it. A stronger acknowledgement of the teardown belongs there.
- **A form of the work page acts only under the claim that it was rendered for.** Each form carries the claim number. The write checks, after the write lock, that the token it uses is the token of that claim.
- **A claim of a person lasts 8 hours.** When the effective route of the type is `human` (the type route, or the service route when the type has none) and its service has `claimSeconds`, the claim takes that value. An explicit claim time wins. A report renews it.
- **The review UI keeps the claim token of a person** in `.checkmate/claims/<workId>` with mode 0600, as the route tokens are kept. The UI uses it only for the person that the claim names. A shell that exports it as `CHECKMATE_WORK` records under the work. A claim that has no token in the UI can only be taken over or stopped there.
- The host still owns models, credentials, tools, and permissions. A route names a harness. It holds no key.
- **The harness of an exploration is fixed at the request.** The request plans the launch for one harness: the model, the tool rules, and the host arguments. A harness that the QA route names wins. When the route names none, the request takes `CHECKMATE_HARNESS` of the requester, then the workspace setting. The Pi extension and the CLI set `CHECKMATE_HARNESS`. So with no harness on the route, an exploration that Pi requests runs on Pi when the workspace setting says Claude Code. The claim names the harness of the stored start. A follow-up resumes the sessions of the exploration, so it runs on the harness of the exploration, and a `harness` on a `qa.follow` route does not change it. Slice 6 decided: a request from a host session keeps this override. A session start under `CHECKMATE_HARNESS` stores that harness, and the claim names it.
- **Trust.** Each external route has one token in a local file in `.checkmate/` with mode 0600. There is no other authentication for now. The actor of a consumer is recorded as `qa:<name>`, `factory:<name>`, or the name of the person. The actor stays a record and is not a proof of identity.

**Automatic next work.** By default core requests no work by itself. A person, a skill, or a pipeline requests each work. The status still shows the next step as text, as today. The `next` field turns on each link separately:

| Link                    | When it is on                                                                                                               | Today                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `reviseAfterAnswer`     | A recorded oracle answer requests `qa.revise` for the plan.                                                                 | Built in `services/links`. Off: a person or a skill requests `qa.revise`.                  |
| `fixAfterAcceptedClaim` | An accepted claim requests `factory.fix`.                                                                                   | Built in `services/links`. Off: a person runs `claim handoff` or `factory fix`.            |
| `retestAfterBuild`      | A `factory.fix` result requests the retest of the defects that it names on its build: see the note below the table.         | Built in `services/links`. Off: a person runs `run begin --retest-of` or `checkmate test`. |
| `planAfterBuild`        | A `factory.build` result requests `qa.plan` for a plan in plan mode.                                                        | Built in `services/links`. Off: a person runs `qa plan`.                                   |
| `exploreAgain`          | A `qa.explore` result with rules that are not clean requests the next `qa.explore`, up to `maxExplorations` for each build. | Built in `services/links`. Off: a person starts the next exploration.                      |

- Each link is one function that runs in the transaction of its trigger and writes a `requested` event, with the trigger as its `cause`, for each work that it requests. The `dedupeKey` stops a second request. A trigger whose work is already open records that as its reason and requests nothing.
- `retestAfterBuild` reads only a `factory.fix` result. Changed in `services/links`: the earlier text named `factory.build` too and implied one request. A `factory.build` names no defect, so a retest after it would guess which defects the build fixes; the status guides that retest. A `qa.execute` work tests one run, so a fix of two runs requests two retest runs, each with its `qa.execute`. The claims of the fix get one `qa.explore`.
- The list of links is closed. A new link is a code change, not a rule language.
- With all links off, the behaviour is stricter than today: an answer no longer starts a reviser. This is the decision of the owner.
- Work that core must do to keep the record correct is not a link and is always on: the release of leases, the cleanup at the end of a work, and the oracle work that a new gap or result creates.

### 2.5 Transport

How Checkmate runs today: a plugin with no npm dependencies and one bundle, a CLI that opens `.checkmate/checkmate.db` directly, a UI server on `127.0.0.1` with a random port that lives only while `checkmate ui` runs, and no daemon. The store design says: "One host writes to one database."

| Option                                          | Fit with the installation                                                                                   | Problems                                                                                                              |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **1. Pull through the CLI and the MCP server**  | Works now. Same store, same transactions. Pipelines already use the CLI. Agents already use the MCP server. | The consumer must be on the same machine or share the folder.                                                         |
| **2. Pull through local HTTP on the UI server** | The server, the bearer token, the held responses, and the SSE stream exist (`P/ui/hooks.ts`).               | It exists only while the UI runs. It is local: a remote service needs a tunnel that the owner of the machine sets up. |
| 3. Outbound webhooks                            | Poor. Nothing is alive to send and retry. The result still needs an inbound endpoint.                       | A daemon, retry state, and secrets for each URL. It breaks "credentials stay with the host".                          |
| 4. Files in a folder                            | Simple.                                                                                                     | A second source of truth beside the store, with no transactions.                                                      |

**Settled by the owner: pull now, ready for push later.** The design is one pull contract with three thin bindings. Build option 1 first and option 2 second. A webhook is a later slice.

- The contract is a set of actions in `plugin/contracts/actions.schema.json`: `next_work`, `claim_work`, `report_work`, `finish_work`, `fail_work`, `lease_resource`, `release_resource`. The schema is already neutral to the transport. The MCP server (`P/action-mcp.ts`) and Pi (`plugin/pi/checkmate-tools.mjs`) serve it in-process.
- CLI binding: `checkmate work next --service qa --wait 30 --json`, `work claim`, `work report`, `work finish`, `work fail`, `work list`, `work show`, `work wait`. The request commands of the QA stages are `qa setup`, `qa plan`, `qa revise`, and `qa execute`.
- HTTP binding: `POST /api/actions/<action>` on the UI server with the bearer token of the route. `next_work` is a long poll.
- Pull is safe after a crash: unclaimed work stays in the store. A person, an agent, and a system use the same calls.
- Until the webhook slice, a system that needs a push writes a ten-line bridge: `checkmate work next --wait` in a loop that posts to its own URL.

**Ready for push.** A webhook is a notification, not a delivery. It says "work exists". The receiver then makes the same `claim_work`, `report_work`, and `finish_work` calls. The event model keeps these properties so that the webhook is a thin layer:

- No event has delivery state. There is no `delivered`, `notified`, or retry field in `work` or `work_events`. A claim is the only proof that a consumer has the work.
- Events have one total order: the row order of the operation log. The UI stream already reads changes after a cursor (`changesAfter` `P/views.ts:1695`). A notifier reads the same way.
- The notifier owns its state: one cursor for each route, outside the event tables. It posts `{workId, type, subject}` for each `requested` event after its cursor. It can send a notification twice. That is safe, because a claim is atomic.
- A lost notification loses nothing. The work stays `requested`, and any consumer can still pull it.
- The envelope is complete without the notification, so the notification needs no secret and no payload.
- The notifier runs where a process is alive: in the UI server, or as `checkmate work notify` in a pipeline. Core does not depend on it.

### 2.6 Resource leasing

**Leasing is in Checkmate core. The owner settled this. A service asks core for a lease.**

Reasons:

- The grant must be one transaction on the store that all consumers share. A built-in QA agent, an external QA system, and a person can work on one instance at the same time. No service can decide for the others.
- The configuration that decides the grant (profile, instance, data policy) is already in the store.
- Recovery after a crash must not wait for an agent or a person. Core can release a lease when a claim expires. A service that is down cannot.
- By default the prepare and cleanup commands of the profile stay with core. Core runs the prepare command when it grants the leases of a work, and the cleanup command when it releases them. This is `runPrepare` and the owed cleanups of today, moved from "start of a run" to "grant of a lease".
- A target can give the reset to Factory with `reset.owner: factory` in its profile. Core then requests `factory.prepare` at the grant and `factory.cleanup` at the release. The lease is granted when `factory.prepare` has its result. After a crash, the `factory.cleanup` work stays requested until Factory does it, and the slot stays held until then. As built in slice 10: the lease is granted only after a result with the status `completed`, and any other end of the prepare gives the grant back. The slot stays held until a `factory.cleanup` work has a result or a person cancels it. A failed or expired cleanup work is requested again. A slot grant stores the slots of its instance, so a change of the profile does not widen the capacity while the grant holds the slot.

**Configuration.**

| Where                            | New field                                                                              | Decides                                                                                                                                                                                            |
| -------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Profile (target, all instances)  | `leases`: for each resource kind, `per` (`work` or `tester`), `required`, `maxSeconds` | What a work needs before it can touch the target.                                                                                                                                                  |
| Instance                         | `slots`: how many works can use it at one time.                                        | Concurrency on the instance.                                                                                                                                                                       |
| Resource records for an instance | `target resource add <target> <instance> <kind> <id> --reference … --facts …`          | The pool: the test accounts that exist. Retired as instances are.                                                                                                                                  |
| Data policy (`reset.owner`)      | New value `factory`.                                                                   | `checkmate` (reset command) and `factory`: `slots` is 1, because a reset erases the data of other works. `isolation`: shared slots, one account for each tester. `environment`: slots as declared. |

A resource record holds names and facts: a user name, a role, and `references` to host secrets. It never holds a password or a token. This is the rule that `instanceCheck` enforces today for entry URLs.

**Flow.**

```mermaid
sequenceDiagram
  participant Q as QA consumer
  participant C as Checkmate core
  Q->>C: lease_resource (claim token, instance slot + 2 accounts)
  C->>C: one transaction: read policy, pool, live leases
  alt free
    C->>C: store the grant, the cleanup debt, and the one owner of the prepare
    Q->>Q: the owner runs the prepare command that the grant stored (marker)
    Q->>C: store the end of the prepare for that grant
    C-->>Q: granted: leaseIds, account names, references, facts
  else busy
    C-->>Q: wait: position 2, retry after 5 s
  else no pool or policy refuses
    C-->>Q: refused: reason
  end
  loop while working
    Q->>C: report_work (renews the claim and its leases)
  end
  Q->>C: finish_work
  C->>C: release leases
  C->>C: after the processes are gone: run the cleanup command when owed
```

Rules:

- **Request.** A work asks for all its resources in one call. The grant is all or nothing. This prevents a deadlock between two works that each hold a part.
- **Grant.** Oldest request first. A waiting request is a row, so the UI can show "x-5 waits for an account on staging".
- **Lifetime.** A lease has no clock of its own. It is live while the claim of its work is live. One `report_work` renews the claim and all its leases. `maxSeconds` in the profile is an upper limit.
- **Release.** By `release_resource`, or by any terminal event of the work.
- **Crash recovery.** The consumer stops reporting. The claim expires. `settleWork` releases the leases in the same transaction. The cleanup is owed from the grant. `checkmate work recover`, the next `lease request`, and the next `work finish`, `work fail`, or `work cancel` run it, as `settleCleanups` does today. The marker `qa-<nonce>-<id>` still names the data to remove. The work returns to `requested` when an attempt is left.
- **Bound on concurrency.** Works on an instance ≤ `slots`. Testers at one time ≤ free accounts. The built-in QA service starts as many testers as it got accounts, and at least one. `explore.explorers` in the profile becomes the number that it asks for.
- **No configuration.** A target with no `leases` field needs no account lease. The slot rule still applies: one work at a time on an instance whose reset is a command. This replaces `runOverlapWarnings`.

### 2.7 Store changes

Schema version 11. Checkmate has no users: no migration, and no code that reads the old shape. As built in slice 5, the schema version is 12. It adds the table `plan_modes` (`plan_id`, `mode`, `rationale`, `actor`, `operation_id`), one row for each decision of the mode. In `plan_promotions`, `run_id` and `result_sha256` can be null, and the new columns `exploration_id` and `rules_sha256` hold the basis of a promotion from an exploratory plan. A `CHECK` allows exactly one basis in each row. As built in slice 10, the schema version is 14. It removes the table `handoffs` and its index `handoffs_plan`. A claim reads its Factory fix from the `factory.fix` work. It adds the table `instance_builds` (`target_id`, `instance_id`, `build`, `operation_id`) with the index `instance_builds_instance`: one row for each redeploy of an instance. An instance row stays immutable. The build that an instance serves is the build of its latest `instance_builds` row, else the build of its body. As built in slice 6, the schema version is 15. A chat turn is `assistant.turn` work. Schema version 16 records commands run by the assistant as operations of the turn. As built in slice 7, the schema version is 17. It removes the tables `exploration_events`, `request_events`, and `exploration_event_costs`. It adds the table `work_event_costs`, the views `exploration_steps` and `turn_steps`, and the index `work_exploration`.

| Table                               | Columns                                                                                                                                 | Note                                                            |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `work`                              | `work_id`, `type`, `subject`, `cause`, `dedupe_key`, `sha256`, `body`, `operation_id`                                                   | Immutable. `body` is the envelope.                              |
| `work_events`                       | `work_id`, `at`, `step`, `who`, `status`, `detail`, `operation_id`                                                                      | Replaces `exploration_events` and `request_events`. Same shape. |
| `resources`, `resource_retirements` | `target_id`, `instance_id`, `kind`, `resource_id`, `body`, `operation_id`                                                               | As `instances` and `instance_retirements`.                      |
| `leases`, `lease_events`            | `lease_id`, `work_id`, resource key; `step` is `requested`, `granted`, `preparing`, `prepared`, `prepare_failed`, `released`, `refused` | State is derived.                                               |
| `operations`                        | New column `work_id`.                                                                                                                   | Links each record to its work.                                  |

`explorations`, `runs`, and `requests` stay as the records of their subjects. A request gets a `work_id` column. As built in slice 6, it gets no column: the dedupe key `assistant.turn:<requestId>` of the work is the link (`turnWork`). An exploration gets none: its rows are immutable, an exploration can be opened before its work exists (`explore open`), and one exploration has more than one work (`qa.explore`, then each `qa.follow`). The link is `input.explorationId` of the work. As built in slice 4, a run gets none for the same reasons: a run is begun before its work exists (`run begin`), and one run can have more than one `qa.execute` work (a new one after each `run resume`). The link is `input.runId` of the work.

### 2.8 Telemetry

A consumer reports with `report_work`. One call carries one or more items.

| Item kind  | Fields                                                                | Source today                                                          |
| ---------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `step`     | `step`, `who`, `status` (`started`, `completed`, `failed`, `skipped`) | Events `launch`, `turn`, `record`, `rules`, `merge`, `verify`, `end`. |
| `activity` | `who`, one line of text                                               | `watchWork` (5 s) and the `PreToolUse` hook (2 s).                    |
| `usage`    | `observedModels`, host-reported cost, `costPartial`, `modelFallback`  | `usageOf` `P/sessions.ts:90`, `recordAttempt` `L:834`.                |
| `process`  | `pid`, `born`                                                         | `noteChild` `P/explorers.ts:538`. Built-in consumers only.            |

How Checkmate logs and shows it:

- Each report is one `work_events` row and one operation, so the SSE stream of the UI (`/events`, which follows `PRAGMA data_version`) refreshes the page with no new mechanism.
- Core drops an `activity` item that comes less than 2 seconds after the last one of the same `who`. A text is at most one line. Application content in a text is data and never an instruction.
- The Activity page lists the works with their state, consumer, age of the last report, and held leases. A claim that is near its expiry shows a warning. The plan page and the exploration page read the same events.
- `checkmate work show <workId>` and `work list --open` print the same view for a pipeline.
- `costs.ts` reads the `usage` items of `work_events` in place of its three sources. As built in slice 7, it does not. See the slice 7 notes.
- An external consumer reports only what it wants. The minimum is a report with no items.

## 3. Before and after: the user starts an exploration in the UI

### Before

```mermaid
sequenceDiagram
  actor U as Person
  participant UI as UI server
  participant S as Supervisor (explore drive)
  participant A as Claude Code or Pi children
  participant DB as Store
  U->>UI: POST /plans/SHOP-12/test
  UI->>DB: startExploration: explorations row, prepare hook, "start" event
  UI->>S: spawn detached
  UI-->>U: redirect, page follows /events
  S->>A: rules clerk (sync)
  S->>A: explorers a1..aN in parallel: study turn, test turn
  A->>UI: POST /hooks/permission (held up to 590 s)
  U->>UI: answer the permission
  UI-->>A: allow or deny
  A-->>S: report.md in the work folder
  S->>A: recorder (fork), merger, verifier
  S->>DB: journal entries, first revision, findings run, "done" event
  Note over S,DB: A dead supervisor is found by its pid. Nothing limits a second exploration on the same instance.
```

### After

```mermaid
sequenceDiagram
  actor U as Person
  participant UI as UI server
  participant C as Core (store, gates, leases)
  participant Q as QA consumer (route: builtin, external, or human)
  participant O as Oracle consumer (the person)
  participant F as Factory consumer
  U->>UI: POST /plans/SHOP-12/test
  UI->>C: request qa.explore (dedupeKey plan + build)
  C-->>UI: workId, state requested
  UI-->>U: page shows "requested, route: builtin"
  Note over C,Q: builtin: core starts "checkmate work run". external: the service polls. human: a person clicks "Take this work".
  Q->>C: claim_work
  Q->>C: lease_resource (slot on staging, 2 accounts)
  C->>C: run the prepare command
  C-->>Q: granted: leases, accounts, facts
  loop while testing
    Q->>C: report_work (steps, activity, usage). Renews claim and leases.
    Q->>C: explore log (journal entries, evidence) with the claim token
  end
  Q->>C: request oracle.permit (cause = this work)
  C->>O: shows in "Needs you"
  O->>C: explore permit
  C-->>Q: decision
  Q->>C: first revision and findings run under the claim (built-in consumer only)
  Q->>C: finish_work
  C->>C: completion check, "done" event and result in one transaction, release leases
  C->>C: run the cleanup command when owed
  C-->>UI: result event, page refreshes
  C->>O: oracle.triage and oracle.answer for the open claims and questions
  O->>C: claim accept
  Note over C,F: A person requests factory.fix. Core requests it only when fixAfterAcceptedClaim is on.
  C->>F: factory.fix (the accepted claims with evidence)
  F-->>C: result: new build ID and instance. The plan now waits on QA for a retest.
  Note over C,Q: The QA consumer stops reporting: the claim expires and the leases are released. A work with an attempt left returns to requested. An exploration has one attempt, so it ends as expired.
```

The built-in QA consumer keeps the supervisor, the testers, the recorder, the merger, and the verifier. They are its implementation. It reports them as `step` items.

As built in slice 3:

- **The end state.** An exploration ends as its work ends. `failed` work gives a `failed` exploration, `cancelled` gives `stopped`, and `expired` gives `interrupted`. The exploration state reads these three from the work, and the expiry from the claim. Each terminal work event and the matching exploration event are one transaction, through the `complete`, `failed`, and `cancelled` steps of the work type. This holds for each consumer kind.
- **The processes of a claim.** A process ID is no identity, so Checkmate signals only two kinds of process, and never a group: a child that the signalling process started itself and that has not exited, and a process that has the owner mark of a claim in its environment. Each claim has a random owner mark. The runner writes it to `.checkmate/tmp/owned/<workId>.<claim>` before it starts a process and gives it to each process that it starts. One function ends the processes of a claim, and only after the exact claim has a stored end. A runner that gets a stop signal stores the failure of its work first. A recorded process without the mark is left alive and reported. The record goes only when each recorded process is known to be gone. A new test does not start while a claim that is not live has its record. The mark can be copied, and macOS hides the environment of its system programs: `docs/reference.md` lists these limits.
- **The start context.** The request reserves the runner in its transaction, so only the requester starts it. The runner has the `PATH` and the host configuration that the request checked. A reserved runner that fails to start keeps its reservation: the reply of the request gives `checkmate work run <workId>`, and the work shows as stranded. Work that was requested for a consumer that is not built in is never run by the built-in consumer, also after a route change.
- **Other consumers.** With a route that is not built in, a start needs no local harness, checks no host arguments, and runs no prepare command. The data rules of the start give the prepare command to the consumer. The lease design of 2.7 moves the prepare to the grant of a lease for each consumer.
- **One test of a plan at a time.** Until leases exist, a start of a test or of a follow-up is refused while another test or follow-up of the plan has open work. Tests of different plans on one instance are not serialized: leases (slice 9) do that. On the process path, `explore wait` waits for the process record to clear after a result, failure, or stop. If teardown is still pending at the deadline, the wait reports a timeout.
- **HTTP.** The HTTP binding has no call for rules or journal entries. An external consumer records them with the CLI in the workspace under its token.

As built in slice 4:

- **The request fixes the launch.** `qa setup`, `qa plan`, `qa revise`, `qa execute`, and the tool `request_work` request the work. The request reads the subject, the route, a duplicate, and the held processes after the write lock. With a built-in route it stores the harness, the tool rules, the host arguments, and the time limit in `input.launch`, and reserves the runner. Work with no `launch` is never run by the built-in consumer. `qa.plan` needs a build and an instance in its input.
- **One attempt.** Each stage type has one attempt and no deadline. An expired claim ends the work. Nothing runs a paid stage again.
- **The run belongs to its open work.** While a `qa.execute` work is open, only a write under its claim changes the run, and `run finish` and `run resume` are refused. Only the finish of the work finishes the run. When the work fails, is cancelled, or expires, the run is `started` with its records. A person resumes it and requests the work again, or finishes it as interrupted.
- **A work token limits writes.** Checkmate checks the live claim inside the write. A consumer token can write only the commands allowed for its work type, on the records of its own work. An `assistant.turn` token with a live claim acts for the operator. A process with no token acts as the operator. This also applies when an agent started for a claim drops its token. Checkmate does not detect that.
- **The check reads the record.** The finish transaction checks the records of the work. QA stage checks count writes under the work ID. The `qa.execute` check also counts outcomes that the run already had when the work was requested.
- **Request and wait.** `work wait <workId>` and `--wait` on a `qa` command wait for the end of the work. A wait also returns when the runner is stranded, with `checkmate work run <workId>` as the recovery. At an end, the wait stores an expiry that only the clock knows. When the runner is gone, the wait ends the processes of the claim through `endClaimProcesses`. `request_work` requests, then waits without blocking the event loop. With the `workId` of an earlier reply, it waits for that work and requests nothing. For a route that is not built in, its reply is a handoff, not a result.
- **Usage.** The built-in consumer reports one `step` item and one `usage` item for each worker call. `work wait` and the costs of a run read the `usage` items. The attempt records and the `delegate` operations are gone.
- **Claims of `qa.plan`.** The planner records an immediate defect in an exploration that it opens under the work (`explore open`, `explore log`). The result names these explorations in `explorationIds`.
  As built in slice 9:

- **The prepare command runs after the grant write, outside the write lock, and it has one owner.** One write decides the request and stores the grant with the prepare command of that time. The request write that finds the grant with no prepared target stores its caller as the owner (`preparing`: a token, the process ID, and its start time) and gives the command only to that caller. Each other caller gets `preparing` and asks again. The owner runs the command: `lease request` in its own process, the built-in runner as a process of its claim, the HTTP binding as a child of the UI server. A second write stores the end (`prepared` with the facts, or `prepare_failed`), only from the owner and only for that grant. A prepare that fails gives the leases of that grant back in that write, and the request is refused with the reason. The built-in runner then fails its work with the cause `resource_unavailable`. This is the ownership rule of the cleanup settler, applied to the prepare.
- **A hook owns its processes as a claim does.** A hook is one run of a prepare or cleanup command. A write stores its owner. The owner makes the record of the hook (`.checkmate/tmp/hooks/<slot lease ID>.prepare` or `<debt key>.cleanup`) before it starts the command, and each process has `CHECKMATE_HOOK=<token>`. Only `endHook` removes the record, through `endOwned`, the one function that ends processes. So a hook can touch the data while its stored owner lives or its record exists. When the owner is gone and no end is stored, the recovery ends the processes, and the next request of the claim runs the prepare again. A prepare command must be safe to run two times.
- **The processes of a prepare belong to its grant.** They can live while the lease is live. When the lease has ended, `endLostHooks` ends them, also a command that still runs. The settler ends the processes of a cleanup when its command has returned, before it removes the debt.
- **The cleanup is owed from the grant.** A consumer that stops after the grant leaves the debt. The existing settler (`settleEnded`, `settleCleanups`) runs it after the work ends and its processes are gone. These entry points run it: `work finish`, `work fail`, `work cancel`, `lease request`, `checkmate work recover`, and the built-in runner at the end of its work and while it waits. The UI server starts `checkmate work recover` as a child after `finish_work` and `fail_work` over HTTP and for a lease call that waits on a recoverable hold. A cancel in the review UI runs no cleanup. A report runs none.
- **A debt has the ID of its own lease.** The key of a leased debt is the slot lease of its grant (`debtKey`), never the marker. A later grant for the same data makes its own debt and waits for the earlier one. The settler takes a debt in one write, and only when it is still owed, no live process owns it, and its lease is not in use (`leaseInUse`: a stored release, no prepare hook, no process record of the claim). Before a cleanup helper starts its command, it takes the write lock and checks that the debt still bears the token from its caller. The helper takes ownership in that write. If recovery already took or cleared the debt, the helper runs nothing. `checkmate cleanup <id>` goes through the same write. `checkmate cleanup <id> --forget` removes a debt whose stored command can never pass.
- **One rule says when a resource is free** (`holds`): its previous lease has a stored release, no prepare hook, no process record of its claim (`.checkmate/tmp/owned/<workId>.<claim>`), and no debt. A waiting reply with `recoverable: true` says that `checkmate work recover` can end the hold. It cannot when a process is not proven or when a cleanup command fails: then a person acts, and `lease list` says what to do. The built-in runner starts recovery in a child while it waits. Each cleanup command has its own time limit. This rule holds a resource longer than the earlier one: a held resource is visible and a person can free it, an overlap is not.
- **The UI server runs no command in its own process.** The HTTP lease call does its two writes in the server, each with the route check and the claim check inside the write. The prepare command and the recovery are children, so each other caller gets its answer in that time.
- **The queue is cooperative, and it has no bound.** The oldest request is decided first, and each request behind it waits, also when its own resources are free. A request keeps its place while its claim is live. A cancel, a release, or the expiry of the claim removes it. Checkmate does not skip a head request that cannot be granted now: a skip can starve it.
- **A follow-up gets its current resources.** The brief of each resumed tester says that each leased resource of an earlier turn is not its own now, and gives the leased resources of the follow-up grant, or says that the turn has none. A grant stores whether each resource kind is per tester. The brief uses that stored rule. If an earlier grant has no stored rule, multiple resources of one kind identify a per-tester grant.
- **`maxSeconds` ends the claim.** The claim expires at the grant time plus the smallest `maxSeconds` of the granted kinds. No report renews it past that time. The lease ends with the claim.
- **Core derives the need from the work type.** Each work type that touches the target has a `needs` hook: the instance, the build, the number of testers, the marker, and whether the grant prepares. The grant write checks the deployed build. If the instance serves a different build, the lease write fails the work. A session step reports that failure reason. On an instance with no declared build, the operator specifies the build. The call takes only the claim token.
- **A follow-up prepares fresh data.** `qa.follow` asks for a slot and the accounts of its testers. Its grant waits for earlier cleanup, prepares the data, and incurs its own cleanup debt. The brief gives only the facts of this grant.
- **The wait.** A waiting request is a set of rows with the step `requested`. The reply gives `position`, `waitsFor`, and `retryAfterSeconds` (5, not 15). The built-in runner reports the activity `Waits for a lease.` and keeps its claim with its reports.
- **A lease reply names its result in the field `lease`** (`granted`, `waiting`, `preparing`, `refused`). The field `status` stays the status of the reply.
- **A run holds a slot through `qa.execute`.** `qa.execute` and `qa.plan` have a `needs` hook: a slot of the instance and one account. The grant of `qa.execute` prepares the data. The grant of `qa.plan` only leases resources. `qa.setup` and `qa.revise` have a hook that returns nothing: a setup has no instance yet, and a revision does not touch the target. `driveStage` calls `awaitLease` after the claim and the heartbeat, before the first agent starts. The reset before each test stays in the runner: it has the environment of the claim, so it is a process of the claim, and the record of the claim holds the slot until it is proven gone.
- **The prepare and the cleanup of a run are under the lease** (closed by `services/run-lease`). See "As built in services/run-lease".
- **The session path keeps its prepare at the start** until slice 6, when a session claims `qa.explore` work. Slice 6 moved the prepare of the session path to the grant.
- **`reset.owner: factory` is refused at the grant** of a work that prepares, with a text that names `factory.prepare`. Slice 10 adds the Factory work types. Slice 10 replaced the refusal: the grant requests `factory.prepare`.
- **One test of a plan at a time** stays. Tests of different plans on one instance are serialized by the slot rule.

As built in slice 5:

- **The mode is a record.** The plan request has an optional `mode` (`exploratory` or `plan`). An absent mode is `exploratory`, the designed default. `plan open --mode` and the New change form set it. `checkmate test` always opens an exploratory plan. The table `plan_modes` keeps each decision of the oracle. `planMode` (`P/plan-mode.ts`) reads the latest row, else the request. `plan mode <planId> <mode> --rationale` is guarded as `plan promote` is: the operator or the chat assistant can run it. A repeat of the current mode records nothing. `plan mode` is refused while the plan has open QA work, requested or claimed, or a running exploration. So no work of the old mode stays live after a change.
- **The mode decides four things, each inside its write.** The status of a plan with no revision (`needs_plan` on QA in plan mode, the exploratory block otherwise). Whether `qa.plan` can be requested: only in plan mode. Which gate promotes: the run gate or the clean-rules gate. Whether the plan edit after an exploration adds tests: only in exploratory mode. `autoMode` explores an exploratory plan that is not promoted.
- **The first-build wait.** `buildWait` is the one rule. A plan in plan mode waits, and an exploratory plan waits when its request names a build and the profile has `startup.waitForBuild: true`. The wait applies while the plan has no revision and no exploration, and ends when an active instance serves the build of the request (with no build: when the target has an active instance). The state is `needs_build` on Factory. The request write of `qa.plan`, the write of `explore open`, and the start writes of an exploration and a follow-up call `requireNoBuildWait`. Today a person registers the build with `target instance add … --build`, which the `next` line gives. `buildWait` is the seam where slice 10 requests `factory.build`. Slice 10 reports the open `factory.build` work there and does not request it.
- **The request names a build.** The design had no field that names the build of a plan. The plan request got an optional `build`. `plan open --build` sets it. `checkmate test` stores it only when the caller gives `--build`. `qa plan` uses it when `--build` is absent.
- **The clean-rules gate as built.** `cleanRules` (`P/promotion.ts`) is the one function. The status and `plan promote` use it, and `plan promote` runs it inside its write. It is the whole gate. It takes the latest build of the plan and returns each reason that applies: no exploration on the build; the latest exploration on the build is not completed; an open claim of the plan; an open question, also of an exploration that did not complete; an answer of the plan that no exploration tested on the build; an open run defect, also of a findings run; a started run; no revision; a revision that waits for approval or is rejected; an open gap, an unadopted run gap, or a pending decision; no rules; a rule with no test, or a test that is not ready; a wrong verdict, no verdict, a rule that changed after the build was explored, or a verdict with no evidence on the build. The evidence of a verdict is the `saw` text of its criterion entry. Claims, questions, answers, and run defects count for the whole plan, and verdicts for every exploration on the build, not only the latest exploration.
- **Evidence is tied to the rule text.** When an entry is logged, `insertEntry` (`P/journal.ts`) sets `ruleSha256` on each criterion entry with a rule: the digest of the text of that rule in the charter of the exploration (`ruleTextSha256`, `P/rules.ts`). A caller cannot set it. The gate counts a verdict only when its digest is the digest of the current rule text. `plan edit` can change the text of a rule under its ID, also while an exploration runs; the charter keeps the tested text. The status of the plan agrees with the gate: `ready_to_promote` only when `cleanRules` is clean.
- **Promotion with an exploration basis.** In exploratory mode `plan promote` refuses `--run`. It needs the latest revision, the latest build, and clean rules. The approval and a started run are reasons of the gate. The row stores `exploration_id` and `rules_sha256`, the digest of the rules, their tests, and their verdicts. `plan promotions` gives `basis`. `permanentSelection` (`P/permanent.ts`) checks for this basis the snapshot digests, that the exploration belongs to the plan and has the build of the promotion, and that `rules_sha256` is 64 hex characters. No result acceptance applies.
- **The plan edit after each exploration.** `exploredRevision` (`P/testRevision.ts`) runs where `firstRevision` ran, on the process path and the session path. It also runs after a follow-up that recorded a session, on both paths. With no revision it saves revision 1. In an exploratory plan that is not promoted, it adds the test `T<ruleId>` for each rule with a verdict and no test, and removes the gap `U<ruleId>` of that rule only when the gap is exactly the generated unchecked-rule gap, this exploration gave the rule a verdict, and a test covers the rule. A gap that a person wrote stays. A refused edit does not fail the exploration.
- **Findings runs hold the loop.** A findings run is a run like the others. Its defect keeps the plan `defects_open` and is a reason of the gate until a retest run closes it, also after the claim is closed.
- **A plan in plan mode with no revision takes only `qa.plan`.** The start write of an exploration, of a follow-up, and of `explore finish`, and the write of `harvest`, refuse it: `Plan <planId> is in plan mode and has no plan yet. QA writes it first.` `explore open` and `explore log` stay allowed, so the `qa.plan` worker records an immediate defect. `plan save` from an exploration is also refused inside its write. With the start refused and the mode fixed while an exploration runs, no derived rules are written for such a plan.
- **A question is answered once.** The first revision from an exploration has a gap for each rule with no verdict, and no gap for a question. An open question stays a question of the exploration, and the clean-rules gate counts it. A question that does not block testing leaves the status `ready_to_test`, with the question as a reason. A blocking question gives `needs_triage`.
- **Actors.** A stage worker writes as `<harness>:qa.<stage>`, for example `claude:qa.plan`. The briefs of `qa.plan` and `qa.revise` are `plugin/references/qa-plan.md` and `qa-revise.md`.
- **Words.** The option `--mode` of the `test` command is not renamed. `docs/reference.md` states the two meanings of "mode" once.
- **Not built here.** The link `exploreAgain` is built in `services/links`. The UI requests QA work from the plan page: request the plan, request the revision, execute a run, and explore again. The UI has no promote button: the status gives the `plan promote` command.

As built in slice 10:

- **Four Factory work types** in `P/factory-work.ts`: `factory.build`, `factory.fix`, `factory.prepare`, and `factory.cleanup`. Each has an input schema, a reply schema, and a completion check that gives reasons and never throws for a bad reply. Each request has two attempts and no deadline.
- **No built-in Factory agent.** `services save` refuses a `builtin` route for `factory` and for each Factory type (`checkedRoute`). A stored setting can be older than the rule, so each Factory request also refuses a built-in route inside its write (`requireFactoryRoute`). The default stays a person. Factory starts no process, and core signals none.
- **A request is an operator command.** The write checks the plan, route, build, and open work after the write lock.
- **Core requests no `factory.build` by itself.** `buildWait` reports the open `factory.build` work of the plan (`work`, and one more sentence in `reason`), or names `checkmate factory build <planId>` in `next`. The hand path `target instance add … --build` stays as the second `next` line. The wait still ends only when an active instance serves the build. Reason: each automatic request is a link, and the links are another slice.
- **The build of `factory.build`** is `--build`, else the build that `buildWait` names, else the build of the plan request, else null. A given `--build` must equal a named build of the wait. A build that the plan has tested (`buildOrder`) or that an active instance serves is refused in the request.
- **The reply is a receipt, checked and recorded in the finish write.** The reply of `factory.build` and `factory.fix` is `build`, `instanceId`, and, for a new instance, `instance`. The check refuses a build that the plan has tested, and, for a build work with a named build, any other build. The rule is: the build is new, and the instance is new or a redeploy. The check refuses a build that any instance of the target serves or served before (`build` and `earlierBuilds` of `instanceRecord`), active or retired. This includes an instance that a person added after the request; for `factory.build` the reason names `checkmate work cancel`. A new instance passes the checks of `target instance add`: `insertInstance` in `P/targets.ts` is split, and `checkedInstance` is the shared check part. An instance that exists is a redeploy: it must be active, and a given `instance` must have the stored values apart from the build (`sameInstanceValues`). A redeploy is refused while a test uses the instance, in the finish write: a hold of `holds` in `P/leases.ts` (`instanceHolds`, the sentences of `holdText`), a run on it with no result (`startedRuns`), an exploration on it in a running state, or open QA work that needs the instance, including a queued `qa.plan`. The reason names the use, and the claim stays live, so the consumer finishes again later. The `complete` hook then inserts the new instance with the build, or one `instance_builds` row, in the finish transaction. The row has the work ID of the finish through its operation, and the completed data has `redeployed`. A redeploy changes no other instance and no plan. A delivery retires no instance. There is no `replaces` field. A refused finish writes nothing and keeps the claim. A new optional `subjects` hook of `WorkType` adds `plan:<planId>` and `target:<targetId>` to the finish, so their pages refresh.
- **`factory.fix`.** `claim handoff <planId> <claimId...>` requests it for chosen claims, and `factory fix <planId>` for each open defect: each open claim in `factoryStates` and each run with an open defect (`openDefectRuns`) that is in no open fix work and in no testable delivery (`defectsOutsideFix`). An explicit claim must be open: `Claim C is closed. Factory fixes an open claim.` A claim and a run are in one open fix work at most. The same set as an open fix work returns that work with `recorded: false`. The dedupe key has a digest of the sorted claims and runs.
- **The `handoffs` table is removed**, with its index, `handOffClaims`, `--to`, and `--undo`. A claim shows `fix` in place of `handoff`: the latest `factory.fix` work that names the claim and is open or has a result, with its state, build, instance, and `testable` (`claimFixes`). The schema version is 14, which also adds `instance_builds`.
- **The loop after a delivery.** One read model, `fixWorks` in `P/factory-work.ts`, gives each `factory.fix` work with its delivery. A delivery is testable while its instance is active and serves the build, until the plan records evidence on that build. Checkmate counts journal entries, assertion observations, run evidence, and run findings. A retest cancelled without these records leaves the delivery testable. Its defects stay out of new fix requests. A `factory.build` result gives no retest guidance: the build wait ends by its own rule. An open defect (a claim in `factoryStates`, or a run defect) is covered when a testable delivery names it. When each open defect is covered, the state is `needs_retest` on QA, with one reason and one retest line for each testable delivery: `checkmate test … --build … --instance …` for claims, and `run begin … --retest-of <run>` for each run that the delivery names. Else the state stays `defects_open` on Factory: it adds the reason `Factory delivered build B on instance I for <IDs> (work W).` and the retest line of each testable delivery, next to the `factory fix` and `claim handoff` lines. After a person retires the instance of a delivery, or a later delivery redeploys it to another build, its defects are outside Factory again. The guidance then names only the build that the instance serves now. The plan page offers Request fix whenever `defectsOutsideFix` has a claim or a run, in `defects_open` and in `needs_retest`. Core requests no retest.
- **`factory.prepare` belongs to its grant.** The grant write of a target with `reset.owner: factory` requests it: the subject is the marker ID, the dedupe key is the slot lease, and the cause is the work that holds the lease. The slot `granted` detail has `reset: 'factory'`. A Factory grant has no hook, no hook owner, and no entry in the debt list. The consumer gets `preparing` until a completed result exists. The lease request write of the live claim is the only place that stores `prepared` (with the facts and the work ID) or `prepare_failed`. A result with the status `failed`, a failure, an expiry, or a cancel of the prepare work stores `prepare_failed` and gives the grant back, and the request is refused with the reason. Until then, the `held` hold of the grant names the prepare work and its state. After a prepare that ended with no data, it says that the next lease request gives the slot back, and names `checkmate work cancel <workId>` to free it now. `lease list`, `work show`, and the UI read it through `holdText`. `releaseRows`, the one place that releases granted leases, cancels the open prepare work of a released Factory grant in the same transaction (`withdrawWork`, actor `checkmate:leases`).
- **The debt of a Factory grant is derived.** A released Factory grant is unsettled until a `factory.cleanup` work with the dedupe key of its slot lease has a `result` or a `cancelled` event. The only result is `completed`: `cleanupCheck` refuses a reply with the status `failed`, so a cleanup that failed is a failed work and the debt stays. The operator or the chat assistant can cancel a cleanup work. Core never withdraws it. `holds` keeps the resource until then, as its last reason. `holdText` names the open cleanup work and `checkmate work cancel`, which is not recoverable, or says that the cleanup is not requested yet, which `checkmate work recover` ends.
- **`requestFactoryCleanups`** requests the cleanup work only when the lease is not in use (`leaseInUse`) and no cleanup work is open. It reads first and writes nothing when nothing is due, then checks again inside one write (`lease cleanup`, actor `checkmate:leases`). The write is bookkeeping and passes under the write guard of a claim that is gone. `settleEnded` calls it, so each recovery entry point does, and the one-second timer of the UI server calls it. A failed or expired cleanup work is requested again. A person frees the slot with `work cancel`, or takes the work and finishes it.
- **The capacity of a slot comes from the grant.** The slot `granted` event of each grant stores `slots`, the effective slots of the instance at the grant (`slotsOf`). The grant write reads the current holds. The capacity for a new slot is the smallest of the slots under the pinned reset, the current profile and the stored `slots` of each slot hold. So a Factory grant with one slot holds the instance alone while Factory prepares and while its cleanup is owed, also after `reset.owner` changes. A profile change is not refused.
- **Limits.** An external Factory process is not known to Checkmate, so a cancelled prepare can still run outside. The links `fixAfterAcceptedClaim`, `retestAfterBuild`, and `planAfterBuild` are built in `services/links`. The `request_work` tool does not request Factory work.

As built in `services/links`:

- **One function for each link** (`P/links.ts`). Each link runs inside the write of its trigger, in a savepoint. `runLink` reads `services.next` in that write. An off link does nothing and records nothing.
- **The triggers.** `gap answer` of a gap (`answerGap`) triggers `reviseAfterAnswer`. An answer to an exploration question is no trigger. The first `claim accept` of a claim (`decideClaim`) triggers `fixAfterAcceptedClaim`; a repeated accept is no new trigger. The result of a work (`finishWork`) triggers the other three: `factory.fix` triggers `retestAfterBuild`, `factory.build` triggers `planAfterBuild`, and `qa.explore` triggers `exploreAgain`. The result links run after the operation row of the finish exists, in the same transaction (`Change.after`), so they see the instance that the delivery added.
- **A link requests through the request path of a person.** `insertQaRequest`, `insertFactoryFix`, and `insertExplorationRequest` hold the checks of a request; the CLI, the UI, and the links call them. A link is core, not a process of a claim. All guards of a request apply: the route, the free plan, the lost processes, the build wait, and the dedupe key. The actor is `checkmate:link:<name>`, and the cause of the work is the trigger work (the oracle work of the answer or the accept, or the finished work).
- **Exactly once.** The dedupe key of the requested work and the trigger rules stop a second request. A repeated finish returns the recorded result and runs no link. A repeated accept or answer is no trigger.
- **A refusal is recorded, not thrown.** When a guard refuses, the savepoint rolls back what the link wrote, and the link writes one `work_links` row with the reason. The trigger write still commits. The plan page lists the links of the plan with their reasons. Any error that is not a refusal fails the trigger write.
- **`retestAfterBuild`.** The claims of the fix get an exploration on the delivered build and instance, as `checkmate test --build --instance` does. Each run of the fix gets a retest run `<run>-retest-N` (`--partial ready_only`, `retestOf`) and its `qa.execute` work.
- **`planAfterBuild`** acts only for a plan in plan mode with no revision. **`exploreAgain`** acts only for an exploratory plan whose `cleanRules` gate is not clean on the build. It counts the explorations of the plan on the build and requests no more than `maxExplorations`; at the limit it records why. The next exploration keeps the level, the explorers, and the tool rules of the one that ended. Its lease waits for the processes of the ended work through the free rule.
- **The runner.** A link reserves no runner. After the trigger write, `startLinkedRunners` starts the built-in runner of each open work that a link requested, and reads no other work: the CLI after `gap answer`, `claim accept`, and `explore done`, and the built-in runner after its claim is gone. The UI starts it too, each second. The runner gets the environment of the trigger without the claim variables (`linkEnv`).
- **What a person sees.** Settings > Services lists the links that are on and warns that a link starts paid agent work with nobody asking. The work page shows "Requested by a link" with the link and its trigger. `work show` has a `link` field.
- **Store.** Schema version 18 adds `work_links` (`link`, `cause`, `plan_id`, and either `work_id` or `reason`).

As built in `services/run-lease`:

- **Each grant of `qa.execute` prepares the run.** `executeNeeds` says `prepares: true`. The free rule runs the cleanup of the earlier grant before a later grant, so a later grant never continues on data that a cleanup removed: it prepares again and owes again. The data reset comes from the profile that the run is pinned to (`LeaseNeed.reset`), never from a later profile: the grant decides the prepare, the debt, and the slots from it, and the reset before each test reads the same profile. The grant freezes the prepare command, owes the cleanup with the ID of its slot lease, or requests `factory.prepare` when the profile has `reset.owner: factory`. So `reset.owner: factory` serves runs as it serves explorations. The marker stays the marker of the run.
- **`run begin` and `run resume` run no command and owe nothing.** `run finish` runs no cleanup, and its reply has no `cleanupFailures`. The one settler (`settleEnded`) runs the cleanup after the lease ended; `work recover` and `lease list` report a failure.
- **A hook that ignores SIGTERM ends.** Prepare and cleanup use the same runner, `runHook`. Synchronous commands wait for a child that runs the hook with its configured time limit. The record of the hook names the process that its owner started, by its process ID and start time. At the time limit, or when the claim ends, `endHook` ends that process and each process with the hook mark: SIGTERM, then SIGKILL. This also ends a `/bin/sh` hook on macOS, which hides its environment. A hook that reached its time limit fails, even if it then exits 0. Failed cleanup remains owed. The slot is free only when no process of the hook lives and the grant has no debt.
- **The known-state file is written after the commit.** A link that rolls back its savepoint leaves no file of its exploration.
- **Each debt has a lease.** `owe` needs the slot lease of the grant, and `settleEnded` settles a debt only when its lease has fully ended. The debt of a run or of a session test with no lease, and `runPrepare`, are gone.
- **The facts come from the grant.** `read_run` and the tester briefs take the prepare facts from the latest grant of the run (`preparedFacts`, `leaseRules`). The run request has no `facts` field.
- **A run that a person drives takes a lease too.** On an instance with a configured slot limit, a resource rule, or a reset hook, `run check`, `run close`, `run finding`, and `run gap` are refused unless they write under a claim that holds a ready slot of the instance of the run (`readySlot`: granted, not released, its prepare ended). A person requests `qa.execute` (route `human`) or takes the work, runs `lease request` under the token, and records under it. The check runs inside each write. A findings run (`request.findingsOf`) records the claims of its exploration and tests nothing, so the rule does not apply to it. The same lease check applies when `qa.execute` finishes. The hand path requires no lease on an instance without a slot limit, resource rule, or reset hook.

As built in slice 6: session path

- **A session test is work.** `startExploration` and `startFollow` (`P/explorers.ts`) request `qa.explore` and `qa.follow` work for a session start as for a process start, in the same write. All checks of the start apply: `openDuplicate`, `requireFreePlan`, `requireNoLostProcesses`, and the tester limit. The route does not apply. The start runs no prepare and owes no cleanup. It reserves no runner. The `notLocal` hook (`consumerOnly`, `P/explore-work.ts`) refuses a session work for the built-in runner and `dispatchWork`.
- **The first `explore next` claims the work.** `claimSession` (`P/agents.ts`) inserts a claim with the kind `session`, the consumer `qa:<harness>` of the stored start, the session period (`sessionSecondsOf`, default 1200 seconds), and the digest of `CLAUDE_CODE_SESSION_ID` (`hostSha256`, name in `claudeSessionName` of `P/sessions.ts`). `claimWork` refuses the kind `session` from any other caller. In the same write callback it creates the record of the owner mark with an exclusive create (`createOwned`) and writes the token to `.checkmate/claims/<workId>.session` with mode 0600 (`sessionTokenPath`). When the write throws, it removes the files that it made. So a claim never exists without its mark record and its token file. The token of a person stays in `.checkmate/claims/<workId>`. `work-claims.ts` moved from `P/ui/` to `P/` because the session path uses it too. A second session that asks at the same time is refused with the consumer that holds the claim.
- **Only the session claims its work.** The `sessionOnly` hook (`P/explore-work.ts`) refuses `work claim` of every kind except `session` and `human`, and `work next` does not offer the work.
- **Each call writes under the claim.** `heldClaim` reads the token of the session and accepts only a live claim of the kind `session`. Else it runs `settleWork`, and for the claim of the token (`tokenClaim`, from the digest in the `claimed` event) it runs `endClaimProcesses`, forgets the token, and runs `settleEnded`. Then it refuses with the state: not claimed yet, claimed by another consumer, cancelled, expired, or ended. The refusal "claimed by" names `checkmate explore stop`. `ownerMark` only reads the record, and a step with no record is refused. `underClaim` sets a `store.work` guard, so each write of `explore next`, `explore started`, `explore done`, and `explore pause` records the work ID and checks the claim after the write lock. It reports the new events of the exploration as progress.
- **The lease runs at the first action of a phase.** `sessionLease` calls `leaseResources` while the phase has no `action` event, or while `claimLease` is not `granted`, because a grant is not yet a prepare. A wait gives a `wait` action with `retryAfterSeconds`, and the action tool tells the host to call again. A refusal fails the work with `resource_unavailable`. `sessionLease` runs `recover()` with no guard first, because it is bookkeeping of all work. Then `leaseResources` runs under the guard, so `lease request` has the work ID. `recordPrepared` clears the guard by design, so `lease prepare` has no work ID. The write that stores the actions checks `claimLease` again (`requireLease`).
- **The end of a phase is the finish.** `finishPhase` runs the completion check first with `checkWork`, which writes nothing. Only when it passes do `removeWork`, `exploredRevision`, and `finishWork` run. A refused check keeps the work folder and the claim, and its hint names `checkmate explore stop`. The reply gives `rulesReason` whenever the plan still needs rules, so the check does not refuse each finish. The entry count of the reply and of `exploreCheck` is `workEntryCount`: only entries under this work count. `finishPhase` fails the work with `agent_unavailable` when no explorer session was recorded. The end event of the exploration is written in the transaction of the work event, through the end hooks of slice 3.
- **Owner mark.** Each task of an agent with a shell (study, test, follow, record, repair, verify, and the repair of the verifier) tells the agent to start each shell command with `export CHECKMATE_OWNER=<mark>;`, the mark of the current claim, and says that it replaces each earlier mark. When a step ends the claim, `underClaim` ends the marked processes in the same way as `heldClaim`. Two steps that report at once with the same seq: the later one reads the seq again, at most five times.
- **One host session.** `requireHostSession` needs `CLAUDE_CODE_SESSION_ID`. `heldClaim` compares its digest with `hostSha256` of the latest session claim before it reads the token file, and refuses another host as "claimed by another session". The `store.work` guard of `underClaim` checks the kind and the host again after the write lock.
- **No action twice.** `answerNext` runs `requireStillDue` inside the write: the events after the read must not hold an action, a follow, or a done. `stepsStarted` reads the given actions inside its write. `stepDone` arms a check that the guard of its first write runs, so the pre-writes of the record are covered too.
- **The fence.** `openFences` (`P/work.ts`) finds each session claim that ended with `cancelled`, `expired`, `requeued`, or a later claim, and has no `unfenced` event. `holds` in `P/leases.ts` keeps its released leases held with the reason `fence`, before the prepare reason. `leaseInUse` gates the cleanup on it. `endClaimProcesses` keeps the mark record of a fenced claim. `unfence` writes the `unfenced` event under the work ID and checks the fence again inside the write: the cause `acknowledged` comes from `endSession` when no marked process is left, `period` from `settleFences` (one period after the stored end, with the time taken after the write lock), and `person` from `checkmate work unfence`. The UI timer and recovery both settle fences. Lease polling requests recovery when a fence blocks the grant and one session period has passed. `heldByProcesses` skips a fenced claim, because its lease already holds its target.
- **The state of the host.** `hostSessionState` gives `paused` (the `paused` hook of the type, from `pauseOf`), `silent`, `expired`, or `fenced`, with the time and a text. `workDetail`, `showWork`, and `leaseBoard` carry it. A pause keeps the lease: a new grant would run the prepare command again. The pause renews the claim for the claim time of a person, and the next step renews it for the session period. `workState` takes the latest renewal for this.
- **The activity line and the stop end.** `writeLine` in `P/ui/hooks.ts` writes only while the work has a live claim, and checks it again in the guard of the write. The stop-end write of `endInBackground` uses its own guard, `stopEnd`: the claim of a stopped test is gone, so the guard needs the stored stop and, for a stop of the whole test, a work that is not claimed.
- **One rule for next.** `next_work` over HTTP calls `nextWork` with the types that the route owns, so it skips a work that only its host session claims, as `checkmate work next` does.
- **Limits.** A sub-agent that does not obey its task starts processes with no mark. Checkmate does not know them. The host agents themselves are not processes of the claim: a stop records the cancel, and the session ends its agents when the next call is refused. A session that stops asking holds its target until its claim expires and one more session period passes, or until a person runs `work unfence`. A session that is killed between the commit of the claim and the end of the call keeps a claim with a token file, because both are written in the claim write.

As built in slice 6: assistant

- **A turn is one write.** `askRequest` in `P/requests.ts` inserts the request and its `assistant.turn` work in one write. The subject is the chat ID, the dedupe key is `assistant.turn:<requestId>`, and `requestedBy` is the person. The work has one attempt and no deadline. The input names the request, the chat, the harness, and the model selection (`work-assistant-turn.schema.json`). The reply is `{answer, denials}` (`work-assistant-turn-reply.schema.json`). `work show` and `work wait` give the answer.
- **No route, and no person takes it.** `routeOf` and `services save` refuse a route for `assistant.turn`. `work take` refuses it, and `work claim` refuses it for every consumer: only its runner claims it. `claimBuiltinWork` claims an unrouted type through `coreClaim`: the consumer is `assistant:<harness>`, the kind is `builtin`, and the claim time is `defaultClaimSeconds`.
- **The turn rule is checked in the claim write** (`turnWaits` in `P/assistant.ts`, the `notNow` hook of the type). At most `maxRunningTurns` (3) turns run. A turn runs while its claim has no stored end, also after its claim time, and while it has a record of its processes (`turnsNow`). A chat has one running turn at most, and a turn does not start before an earlier requested turn of its chat. A runner that the rule refuses removes its marker. `startRunnerOf` starts a runner only when the rule passes now. Only the review UI starts a turn: the UI starts the runner after the post, and its dispatch timer (`dispatchWork(store, env, true)`) starts a turn that waited. The dispatch after a work write of the CLI skips turns, and `nextWork` offers only routed types.
- **The runner.** `driveTurn` in `P/assistant.ts` is the `run` hook. It writes under the claim, reports a heartbeat, an activity item for each tool line, and the usage. The host is held. Its environment is the run environment with the owner mark and the claim token, plus the actor and the request ID, and the hook values of a live UI. With no live UI, Claude Code gets no permission or activity hook, and the Pi hook reaches nothing. At the end the turn finishes with the answer, or fails with the cause `agent_unavailable` and the reason and hint. After the end of its claim it writes nothing. `P/ui/requester.ts`, `staleRequests`, `setRequestState`, `stopRequestRecord`, the queue, and the `state` and `stop` request events are removed. `P/ui/pi-request.ts` moved to `P/pi-request.ts`.
- **The state of a turn is derived from its work:** requested is waiting, claimed is running, result is answered, failed is failed, cancelled is stopped, and expired is interrupted. A turn outlives the review UI. The stop of a turn is `cancelWork` by the person, so the processes end only through the end of the claim.
- **The assistant acts for the operator.** It runs operator commands directly, including Oracle decisions, mode changes, and promotion. Each command checks the live claim inside its write and records the operation under the turn work ID.
- **The work page of a turn** shows its facts, a link to the chat turn, and Stop only.
- **Limits.** A waiting turn with no review UI waits without a deadline. Start the UI or run `checkmate work run <workId>`.

As built in slice 7: one event log

- **One table.** An event of an exploration is a record step in `work_events`, under the work of its phase (`qa.explore` or `qa.follow`). The tester is in `who`. An event of a chat turn is a record step of its `assistant.turn` work. `addRecordEvent` in `P/work.ts` is the one writer. It refuses a step name that a work writes about itself (`workSteps`). `workEvents` reads only the work steps, so a record step does not change the state of a work.
- **Read names.** The view `exploration_steps` gives the record steps of each exploration, with the exploration ID from `input.explorationId`. The view `turn_steps` gives the record steps of each chat turn, with the request ID from the dedupe key. `position` is the row ID in `work_events`. The table `work_event_costs` keeps the cost that Pi recovers later for one step, by the operation, the step, and `who`.
- **An event needs a work.** The start of an exploration and of a follow-up writes its first event after the work insert, in the same write. `explore finish` and the hand path `explore open`, `record`, `explore finish` are removed. `record` is refused for an exploration with no test. `explore open` and `explore log` stay: they write journal entries, not events.
- **Live refresh.** The operations log is the one reader. The UI server matches a work subject to the page subject with the `work:` prefix removed. The supervisor watch of the UI (`supervisorWatch`) is removed, because the work writes refresh the page. `changesAfter` adds `work:<id>` for each work that the write gave an event, also an event of the clock or of the oracle reconcile. So the page of a work refreshes on each change of the work.
- **Telemetry.** The runner reports the `files` event as an activity `Kept <names>.`, the `stray` event as an activity that names the new top-level files, and a `stop` of a tester as the step `stop` with the status `skipped`.
- **Permission requests.** The `cause` of an `oracle.permit` work is the work of the test or of the chat turn that asks.
- **Not done.** `costs.ts` still reads the step events and `work_event_costs`, not the `usage` items. A `usage` item has no step, and the cost that Pi recovers later is for one step. A chat activity is still written two times: as a record step and as a report item.

As built after slice 7: the cost of the oracle reconcile

- **The reconcile derives only what a write changed.** Each connection has temporary triggers on each table of the store (`watchChanges` in `P/oracle.ts`). A changed row adds its plan and the wait categories that it can change (gaps, plans, results, claims) to `temp.oracle_scope`. The map `sources` gives them for each table. A table that no wait reads adds nothing: the operations, the blobs, the leases, the run attempts, the promotions, and the chat requests. A table that is not in the map, for example a target profile, asks for every wait. A step of a run counts only after the run has its result. A work event counts only for a `factory.fix` work, and for the `done`, `follow`, and `followed` steps of an exploration.
- **The clock stays apart.** `settlePending` stores expired oracle claims at each write, as before. A plan with an open `factory.fix` work is derived at each write, because a claim reads the state of that work and the state changes with the clock.
- **A held wait is found by its key.** `heldKeys` reads the open work of the derived waits by their dedupe key, with no body read, so a work that cannot be read still holds its wait.
- **Cost.** One write on the volume seed with about 1,100 decided runs, 10,000 works, and 30,000 work events: 38 ms before, 4 ms after for a write that changes no wait, and 7 ms for a write that changes one plan. With four times that history: 165 ms before, 4 ms and 7 ms after.
- **An end of oracle work is a change.** Each event of an `oracle.*` work, other than `progress`, adds the plan and the category of its wait to the scope. So a cancel, a failure, or an expiry of the work derives its wait in the same write, and an open wait gets new work at once.

## 4. Migration plan

Each slice is one branch from `feature/services` and one pull request into it. Each ends with `npm run phase:verify` green. **M** = mechanical, for the cheaper model. **J** = needs design judgment.

| #   | Branch                           | Kind | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Touches                                                                                                                                                                                                                                   |
| --- | -------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `services/work-store`            | J    | Tables `work` and `work_events`, the envelope schema, request, claim, report, finish, fail, cancel, `settleWork`, the `work` CLI, the work actions, `operations.work_id`, and the completion-check hook. No work type and no caller yet.                                                                                                                                                                                                                                                                                                                                           | `P/store.ts`, new `P/work.ts`, `P/cli.ts`, `plugin/contracts/`, `P/actions.ts`, `P/action-tools.ts`, `docs/reference.md`                                                                                                                  |
| 2   | `services/routes`                | M    | Setting `services` with routes, the `next` links (all off), and the oracle rules with the disclaimer. Route lookup, the detached runner `checkmate work run`, the Settings section.                                                                                                                                                                                                                                                                                                                                                                                                | `P/settings.ts`, `P/work.ts`, `P/ui/screens/settings.ts`                                                                                                                                                                                  |
| 3   | `services/qa-explore`            | J    | UI, CLI, and `start_test` request `qa.explore` and `qa.follow`. The supervisor becomes the built-in consumer: claim, report, finish. Stop becomes cancel.                                                                                                                                                                                                                                                                                                                                                                                                                          | `P/explorers.ts`, `P/explorations.ts`, `P/modes.ts`, `P/ui/server.ts`, `test/explorations.ts`                                                                                                                                             |
| 4   | `services/qa-stages`             | J    | `delegate setup`, `plan`, `revise`, `execute` become `qa.setup`, `qa.plan`, `qa.revise`, `qa.execute` work, requested by `qa <stage>` and `request_work`. `qa.plan` takes a build and an instance. It records claims through an exploration that the worker opens. The launcher moved to `P/launcher.ts` and became the built-in consumer. `verifiedBy` becomes the completion checks in `P/qa-work.ts`. The `delegate` command, `delegate spec`, the `spec` commands, `cli/src/spec.ts`, and `P/spec.ts` are removed. The link `reviseAfterAnswer` is not built and has no slice. | `P/launcher.ts` (from `cli/src/launcher.ts`), new `P/qa-work.ts`, `P/work.ts`, `P/runs.ts`, `cli/src/main.ts`, `P/action-tools.ts`, `P/cli.ts`, `test/e2e/`                                                                               |
| 5   | `services/plan-modes`            | J    | The plan `mode` field, `plan open --mode` and `--build`, `plan mode`, `startup.waitForBuild`, the first-build wait, the clean-rules gate and promotion from an exploratory plan, and the plan edit after each exploration. Remove the `planner` role, the `plan` and `revise` skills, and the `claude:plan` actors. Rewrite `docs/factory.md` for the two modes. The link `exploreAgain` is not built here and has its own slice.                                                                                                                                                  | `P/plans.ts`, `P/promotion.ts`, `P/views.ts`, `P/modes.ts`, `plugin/contracts/plan-request.schema.json`, `profile.schema.json`, `scripts/templates/`, `plugin/skills/`, `plugin/references/`, `docs/*.md`, `.agents/wiki/architecture.md` |
| 6   | `services/session-and-assistant` | M    | The session path claims `qa.explore` work (consumer `session`). A chat turn becomes `assistant.turn` work that core owns. The requester becomes its runner. `staleRequests` and the in-memory queue are removed.                                                                                                                                                                                                                                                                                                                                                                   | `P/agents.ts`, `P/ui/requester.ts`, `P/requests.ts`, `scripts/templates/plugin/skills/test/`, `plugin/pi/`                                                                                                                                |
| 7   | `services/events-fold`           | M    | Remove `exploration_events` and `request_events`. Their writers and readers use `work_events`. `costs.ts` reads `usage` items.                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `P/explorations.ts`, `P/explorers.ts`, `P/requests.ts`, `P/costs.ts`, `P/views.ts`, `P/permissions.ts`                                                                                                                                    |
| 8   | `services/oracle-work`           | J    | Oracle waits become `oracle.*` work in the transaction that creates them. Decision commands finish them. Permission requests become `oracle.permit`. The inbox reads open oracle work. The guarded types `oracle.approve` and `oracle.accept` follow their own route, and `plan promote` stays an operator command. The link `reviseAfterAnswer` waited for slice 4 (`qa.revise`). Slice 8 and slice 4 did not build it, and it has no slice.                                                                                                                                      | `P/plans.ts`, `P/journal.ts`, `P/runs.ts`, `P/permissions.ts`, `P/views.ts`, `P/ui/hooks.ts`                                                                                                                                              |
| 9   | `services/leases`                | J    | Resources, leases, the profile and instance fields, `lease_resource`, the slot rule. The prepare command runs at the grant, and the cleanup is owed from the grant. `reset.owner: factory` is refused at the grant until slice 10. The built-in QA consumer asks for leases. `runOverlapWarnings` is removed.                                                                                                                                                                                                                                                                      | `P/targets.ts`, new `P/leases.ts`, `P/resets.ts`, `P/cleanups.ts`, `plugin/contracts/profile.schema.json`, `instance.schema.json`, `P/runs.ts`, `P/explorers.ts`                                                                          |
| 10  | `services/factory`               | J    | `factory.build`, `factory.fix`, `factory.prepare`, `factory.cleanup`. `claim handoff` and `factory fix` request `factory.fix`, and `factory build` requests `factory.build`. The reply records the build and the instance. The `handoffs` table is removed. No built-in Factory agent. The links `fixAfterAcceptedClaim`, `retestAfterBuild`, and `planAfterBuild` moved out of this slice: they need their own slice.                                                                                                                                                             | new `P/factory-work.ts`, `P/leases.ts`, `P/journal.ts`, `P/targets.ts`, `P/views.ts`, `P/plan-mode.ts`, `P/ui/server.ts`, `docs/factory.md`                                                                                               |
| 11  | `services/http`                  | M    | `POST /api/actions/<action>` on the UI server with route tokens. A sample external consumer as an e2e host.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `P/ui/server.ts`, `P/ui/hooks.ts`, `test/e2e/`, `docs/`                                                                                                                                                                                   |
| 12  | `services/human-work`            | J    | The Activity page lists open work. The work page lets a person take, take over, report on, finish, fail, give back, and stop any routed work that is not oracle work. Oracle work links to the inbox. A type with no form takes its reply as JSON. Slice 12 did not build the forms to record a check and close a test: they need `qa.execute` (slice 4).                                                                                                                                                                                                                          | `P/ui/screens/`, `P/ui/components/`, `P/ui/client/`, the catalogue                                                                                                                                                                        |
| 13  | `services/webhooks`              | M    | Later, not in the first release. A notifier with one cursor for each route posts `{workId, type, subject}` for new `requested` events. No change to the event tables.                                                                                                                                                                                                                                                                                                                                                                                                              | New `P/notify.ts`, `P/settings.ts`, `P/cli.ts`, `docs/`                                                                                                                                                                                   |

| 14 | `services/assistant-api` | J | Later, not in the first release. An outside agent requests `assistant.turn` and reads the result. | `P/work.ts`, `P/ui/server.ts`, `docs/` |

Order: 1 first. After 1, these can run in parallel: 2 (routes), 3 (`qa.explore`), 6 (session and assistant), 8 (oracle work), and 11 (HTTP). 4 (QA stages) can also start after 1. 5 needs 3 and 4. 7 needs 3, 4, and 6. 9 needs 3. 10 needs 8 and 9. 12 needs 2 and 8. 13 and 14 need 11 and come after the first release.

**Collisions with other open work.**

- Pull requests 99 (UI component architecture) and 100 (design system and catalogue) are merged, and `feature/services` has them. Pull request 97 is closed. Check this again before slice 2.
- Slices 2, 8, 11, and 12 change `P/ui/server.ts`, `P/ui/screens/`, and the components. They must follow `docs/design-system.md` and add catalogue references from CI. If UI work is still open on other branches, do these slices last.
- Each slice rebuilds `plugin/dist/checkmate.js`, `client.js`, and `style.css`. Never merge these files by hand. Rebuild them after each merge.
- The slim plugin install work changes what is packed. Slices 1, 4, and 5 add contracts, remove skills, and remove `delegate` and the `spec` commands from `cli/`. Agree the file list with that worker before slice 4.
- Slice 5 edits `scripts/templates/` and the generated skills. No other slice should edit a skill at the same time.

## 5. Decisions

### Settled by the owner on 2026-12-05

| Topic                   | Decision                                                                                                                                                                                                                                                                                                    | Section  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Factory                 | The development service. It builds and fixes the product, receives findings, and delivers builds to retest.                                                                                                                                                                                                 | 2.3      |
| First build             | Factory work: `factory.build`.                                                                                                                                                                                                                                                                              | 2.3      |
| Leasing                 | In Checkmate core. A service asks core for a lease.                                                                                                                                                                                                                                                         | 2.6      |
| Data reset and accounts | Configurable. Default: core, at the grant and the release of a lease. A target can give it to Factory.                                                                                                                                                                                                      | 2.6      |
| Transport               | Pull now. A webhook comes later as a notification on the same calls. No delivery state in the events.                                                                                                                                                                                                       | 2.5      |
| Event size              | One event for each service task. The steps of the built-in QA are telemetry.                                                                                                                                                                                                                                | 2.2, 2.8 |
| Automatic next work     | Configurable for each link. Default: all off.                                                                                                                                                                                                                                                               | 2.4      |
| Oracle                  | Configurable. Default: a person, or an external system by route. Approval and acceptance go to a non-human consumer only when their own routes name it. Promotion stays with the operator. A built-in AI oracle is allowed with a confirmed disclaimer.                                                     | 2.3, 2.4 |
| Consumer trust          | One token for each external route in a local file. No other authentication for now.                                                                                                                                                                                                                         | 2.4      |
| Chat                    | The built-in assistant of Checkmate, owned by core, not a service. Its turns are `assistant.turn` work. The assistant acts for the operator and runs commands directly. Checkmate does not distinguish between a person and an agent using chat.                                                            | 2.3      |
| Plan modes              | Two modes, chosen by the Oracle for each plan. Exploratory (default): explore at once, set the rules from explorations, explore again until the rules are clean, then promote. Plan: wait for the build, then write the rules and the tests from all context. Review of a ticket before a build is removed. | 2.3      |

No question is open. Two readings in "Plan modes" (2.3) are assumptions that the owner can correct: "now wait" is read as "not wait", and the removal of the review before a build follows from the two modes.
