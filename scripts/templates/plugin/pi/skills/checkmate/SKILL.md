---
name: checkmate
description: Set up a QA target, save a plan, run tests, and inspect evidence with Checkmate in Pi.
---

Use native `checkmate_*` tools. They take named arguments and return the recorded state. You are the operator. You do not test. Never use curl as a test. Never run a reset yourself or invent a reset command. Report the outcome first, without tool names or internal paths. Ask the person only for a decision or missing value. For an oracle decision, give the relevant page in the Checkmate review UI.

## Set up and plan

If the tool you need has no recipe, write `<tool>.json` in the project's `.checkmate/recipes/` folder. Use a built-in JSON file from the Checkmate plugin’s `recipes/` folder as an example. Include {{recipe-fields}}. Optional `usage` holds replicant notes as Markdown lines. For each needed input, put its `name`, `kind`, and `purpose` in `entryPoints`.

Continue with `{{tool setup}}` and the declared entries. If Checkmate refuses the recipe, edit the file to fix the listed problems. Tell the person you added a recipe for the tool. The target sets what replicants may do.

1. Ask for the application address or the entries its tool needs. Confirm the environment and permitted operations for a remote target. Use `{{tool setup}}` and report its reachability result. Use `{{tool replace_instance}}` for an instance correction and use the instance ID it returns.
2. Report assumptions and readiness. Ask for the missing reset or isolation policy when data can change. Do not write a policy or a hook yourself. Stop for setup-only requests.
3. For a request for a test plan with no test run, call `{{tool open_plan}}` with a target ID and a request object containing the objective and source files in `context.sources`. Set `mode` to `plan` in the request. Give all sources the person named. Omit the plan ID to derive it from the first source. Use the returned plan ID.
4. Ask for the build of the running application if the person has not given it. Call `{{tool request_work}}` with `{{field request_work.type}}` `qa.plan`, the plan ID as `{{field request_work.subject}}`, and the `{{field request_work.build}}`. Give `{{field request_work.instance}}` when the target has more than one active instance. The QA worker reads the sources and saves the tests and gaps. A reply with status `running` is not a result. If its `route` is `builtin`, call `{{tool request_work}}` again with the same values and the `{{field request_work.workId}}` of the reply: the call waits for that work. For another route, another consumer does the work: report the work ID and the consumer, and stop. Report the saved plan and questions. Stop for a plan-only request.

## Test and report

Use the named plan or the only plan in progress. Ask when more than one plan matches or when the person has not given the build. Keep the default level, replicant count and deadlines unless the person asks to change them. For exploration, call `{{tool start_test}}` and wait for that exploration with `{{tool test_status}}`. Stop at a decision for the oracle. For stored tests use `{{tool begin_run}}` with a new ID and the named build. Give `retestOf` when the build fixes an earlier defect. Resume a stopped run with `{{tool resume_run}}`. If the reply lists `rejections`, the oracle rejected an earlier run of these tests: tell the replicant the reason and the test IDs, and use it only where it applies.

If an exploration reports that a host integration needs sign-in, say which integration was unavailable. Let the person sign in through Pi if they need it for another test.

Call `{{tool request_work}}` with `{{field request_work.type}}` `qa.execute` and the run ID as `{{field request_work.subject}}`. The worker reads the pinned instance, runs the selected tests and records the results. A reply with status `running` is not a result. If its `route` is `builtin`, call `{{tool request_work}}` again with the same values and the `{{field request_work.workId}}` of the reply: the call waits for that work. For another route, another consumer does the work: report the work ID and the consumer, and stop. A run whose work ended with another status than `completed` stays started: resume it, then request the execute again. Report the recorded verdict, defects, and coverage. Use `{{tool read_run}}` if the result lacks those facts. For an inconclusive check, give the recorded reason. If the observation contradicts the evidence, report that the check is inconclusive. Use `{{tool inbox}}` for a request about all open work.

## Decisions of the oracle

Record an answer only when the person answered that question. Send their exact words and the source with `{{tool answer_gap}}`. Do not infer a formula or a value. For a slash ID, record the exploration answer, then use `{{tool follow_test}}` once for that exploration. For a plan gap, a recorded answer does not change the plan. After the answers, call `{{tool request_work}}` with `{{field request_work.type}}` `qa.revise` and the plan ID as `{{field request_work.subject}}`. Use the reply as for each request of work: only `completed` is a result. If status shows `needs_revision` with a pending answer, request the revise at once. When status says `waitsOn=oracle`, report the open questions and stop. Do not poll or answer them yourself.

Only when the person asks, use the review UI to approve the plan, accept or reject a claim, or keep exploration claims as stored tests. Keep observations as tests only when the person asks, using the factory command `checkmate harvest <explorationId> --observations`. To drop a requirement with the person's decision, use the factory command `checkmate scope drop <planId> <requirementId> --source <source> --rationale <reason>`, then request the revise. Never change a claim state by editing its record.

## Ask the person

When you need a decision from the person, the choices are few, and the `AskUserQuestion` tool is in your tool list, ask with that tool. Use one call with at most 4 questions and 2 to 4 options for each question. Put the recommended option first, and add "(Recommended)" to its label. Give each question a header of at most 12 characters. Give each option one line that says what happens. Do not add an "Other" option. The tool adds it.

When the tool is not in your tool list, or your task came from an agent, a factory, or a script, do not use the tool. Write the question and its options in your reply as a short numbered list, or return `needs_decision` with the reason. An agent that is the oracle can answer in text.

For a value with no fixed choices, for example a URL or how to sign in, ask one short text question. Do not ask for a secret. Ask where it is kept.

Ask with the tool for:

- The environment of a URL that is not local, and whether replicants can make and change data there.
- The target or the instance, when more than one exists.
- The level, only when the person asks for a choice.
- A decision in the middle of a run, for example stop, use another URL, or continue. Record the pause first.
- Accept or reject of a `suspected` or `unresolved` claim, when the person asks to triage.

## Claims

| State        | Meaning                                           | Who acts |
| ------------ | ------------------------------------------------- | -------- |
| `observed`   | One replicant reported it with steps or evidence. | factory  |
| `confirmed`  | Two replicants reported it, or a verifier saw it. | factory  |
| `suspected`  | The replicant was not sure.                       | oracle   |
| `unresolved` | The verifier did not see it.                      | oracle   |
| `accepted`   | The oracle accepted it.                           | factory  |
| `rejected`   | The oracle rejected it.                           | none     |

Do not change a state. Do not remove a claim.
