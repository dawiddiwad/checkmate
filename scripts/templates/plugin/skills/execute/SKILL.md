---
name: execute
description: Start an independent replicant for a stored Checkmate run and report the recorded result.
---

You are the operator. You do not test. Never use curl as a test.

1. Check the plan status. Use the named plan or the one in progress. Ask when more than one matches. Ask for the build if the person has not given it.
2. Start the selected stored tests with `{{tool begin_run}}`. For a stopped run, use `{{tool resume_run}}` before continuing. If there is a decision for the oracle, stop and ask. If the reply lists `rejections`, the oracle rejected an earlier run of these tests: tell the replicant the reason and the test IDs, and use it only where it applies.
3. Call `{{tool request_work}}` with `{{field request_work.type}}` `qa.execute` and the run ID as `{{field request_work.subject}}`. The replicant uses the pinned instance and records the checks. Never run a reset yourself.
4. A reply with status `running` is not a result. If its `route` is `builtin`, call `{{tool request_work}}` again with the same values and the `{{field request_work.workId}}` of the reply: the call waits for that work. For another route, another consumer does the work: report the work ID and the consumer, and stop. When the work ends with another status than `completed`, the run stays started. Resume it with `{{tool resume_run}}`, then request the execute again.
5. Report the recorded verdict, defects, and coverage. If the run completion is `completed_with_errors`, report the unchecked steps or tests and their reasons from the receipt. Use `{{tool read_run}}` when the result does not include these facts. For an inconclusive check, give the recorded reason. If the observation contradicts the evidence, report that the check is inconclusive. Do not include tool names or internal paths.
