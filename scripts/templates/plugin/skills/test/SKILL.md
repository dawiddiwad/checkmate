---
name: test
description: Use first for a request to test, QA, check, verify, or retest a change, a ticket, a feature, or a build. Also use it for a request for a test plan, or to apply answers to a plan.
---

Use the Checkmate tools in the current host session. Report recorded outcomes and name the next decision in plain words. You are the operator. You do not test. Never use curl as a test. Never run a reset yourself. Keep tool names, arguments, and internal paths out of replies.

## Choose the work

1. Use `{{tool list_targets}}` and the setup skill if the request needs a target. The target must exist before planning or testing.
2. For a request for a test plan with no test run, do these steps and stop:
   1. Ask for the build of the running application if the person has not given it.
   2. Call `{{tool open_plan}}` with the target, the objective, and all named sources. Set `mode` to `plan` in the request.
   3. Call `{{tool request_work}}` with `{{field request_work.type}}` `qa.plan`, the plan ID as `{{field request_work.subject}}`, and the `{{field request_work.build}}`. Give `{{field request_work.instance}}` when the target has more than one active instance.
   4. Handle the reply as in "Decisions of the oracle". A reply with status `running` is not a result.
   5. Report the saved plan and the open questions.
3. For a request to apply recorded answers to a plan, request `qa.revise` work as in "Decisions of the oracle".
4. Use the named plan, or the only plan in progress. Ask when the plan or build is unclear. For an existing plan, use `{{tool status}}`. For a request to run ready stored tests, use `{{tool begin_run}}` with a new run ID, the plan ID as the reference, and the named build. Use the execute skill. Give `{{field begin_run.retestOf}}` only if the person says the build fixes a defect of the earlier run.
5. Keep the default level, replicant count and deadlines unless the person asks to change them. For exploration, call `{{tool start_test}}` with the plan ID, build, and a named level if the person selected one. For a new plan, give the sources and target. Use exploratory mode when the person specifically asks for exploration. If the tool returns a stored run, execute it with the returned run ID.

## Drive a Claude session exploration

1. Call `{{tool next_tester_steps}}` with the exploration ID. Dispatch all returned actions using the Agent tool. Use the listed agent type or existing agent ID and prompt. Call `{{tool tester_steps_started}}` with the names you started.
2. When a child finishes, call `{{tool tester_step_done}}` with its name and step. Copy the exact `{{field tester_step_done.agentId}}` from the Agent tool. The agent type is not an ID. Give `{{field tester_step_done.failure}}` only when the Agent tool could not start, reach, or complete that agent. When the agent finished and found a defect, omit `{{field tester_step_done.failure}}`. Do not put its finding in the step result. Then call `{{tool next_tester_steps}}` again. A recorded step does not end the exploration. Do not report the exploration as complete until `{{tool next_tester_steps}}` returns `finished`.
3. Use `{{tool pause_test}}` before asking the person for information in the middle of work. Resume with the next replicant steps after the answer.
4. Call `{{tool test_status}}` with `{{field test_status.report}}` true, then read the plan status. Report checks, findings, and questions from the returned record. Follow the decision rules below.

A person can start a follow-up or stop the exploration in the review UI. When the person says that a follow-up waits, do step 1 for that exploration. When a tool replies that the exploration was stopped, end its agents. Do not start more agents for it. Report the stop and its reason.

When `{{tool next_tester_steps}}` returns a `wait` action, the test waits for a lease. Start no agent. Call `{{tool next_tester_steps}}` again after the given seconds. When a tool refuses because the work was cancelled or expired, end the agents of that exploration. Report the refusal. When a tool refuses because the work is claimed by another session, end the agents of that exploration in this session. Do not call the tool again for it. Report the refusal.

For a process exploration, use `{{tool test_status}}` with a bounded wait. Continue until completion, failure, or an oracle decision. Do not start a second exploration to wait for the first one.

## Decisions of the oracle

Record an answer only when the person answered that question. Send their exact words and the source with `{{tool answer_gap}}`. Do not infer a formula or a value. For a slash ID, record the exploration answer, then use `{{tool follow_test}}` once for that exploration. For a plan gap, a recorded answer does not change the plan. After the answers, call `{{tool request_work}}` with `{{field request_work.type}}` `qa.revise` and the plan ID as `{{field request_work.subject}}`. A reply with status `running` is not a result. If its `route` is `builtin`, call `{{tool request_work}}` again with the same values and the `{{field request_work.workId}}` of the reply: the call waits for that work. For another route, another consumer does the work: report the work ID and the consumer, and stop. If status shows `needs_revision` with a pending answer, request the revise at once. When status says `waitsOn=oracle`, report the open questions and stop. Do not poll or answer them yourself.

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
