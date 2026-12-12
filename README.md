#### □ □ ■ □

# Checkmate

### The QA system of record for an agent software factory.

[![npm version](https://img.shields.io/npm/v/%40xoxoai%2Fcheckmate)](https://www.npmjs.com/package/@xoxoai/checkmate)

Checkmate turns a ticket into tests that replicants can run. It records the open questions, gaps, defects, and keeps the evidence with every decision in one database. Replicants and people share that record.

<img src="docs/img/loop.svg" width="880" alt="The double loop. A ticket goes to QA in one of two ways. In explore mode, a swarm of replicants tests the build with no plan first. In plan mode, QA writes tests from the ticket after the first build, then runs them. In the intent loop, a gap goes to Oracle, and the answer makes a new plan revision. In the build loop, a defect goes to Factory, and the fix comes as a new build. In explore mode, when the rules are clean, the Oracle promotes the tests to permanent tests. Plan mode runs the same two loops. To reuse its tests as a permanent snapshot, promote an accepted passing run.">

The Human review UI shows what waits for you: the evidence, findings and gaps. You can also chat with your harness directly.

<img src="https://raw.githubusercontent.com/dawiddiwad/checkmate/1312b13c1338dc8899f6d14c11e78693fdfa954b/ui/plans.webp" width="1440" alt="The Plans list: each plan with its state, its board of rules against the last builds, and the next step.">

<img src="https://raw.githubusercontent.com/dawiddiwad/checkmate/1312b13c1338dc8899f6d14c11e78693fdfa954b/ui/plan-needs.webp" width="1440" alt="Needs you on a plan: the questions that block testing, the findings, and the approvals.">

<img src="https://raw.githubusercontent.com/dawiddiwad/checkmate/f245d032365ed7c38a24fd2664ad2c7407346aa4/ui/plan-rule-evidence.webp" width="1440" alt="One rule of a plan: the rule tree with one rule open, the question and the defect for that rule, and the evidence of the defect with its files and a preview of the first screenshot.">

<img src="https://raw.githubusercontent.com/dawiddiwad/checkmate/1312b13c1338dc8899f6d14c11e78693fdfa954b/ui/run.webp" width="1440" alt="A run: completion, coverage, the checks that did not pass, the tests, and the decision panel.">

## Core Idea

Traditional control systems might regulate temperature, aircraft altitude or motor speed. The Checkmate-enabled factory attempts to regulate something much more abstract: the alignment of software behavior with human intent.

QA sits at the center of the agentic dev lifecycle and indirectly drives each iteration through contracts, policies and a system of record, instead of being an afterthought at the end.

<img src="docs/img/control-loop.svg" width="880" alt="The core idea, as a closed-loop control analogy. Intent is the reference. Factory is the controller. The software is the actual state. Checkmate QA measures the divergence. In the build loop, a defect goes back to Factory, which corrects the software. In the intent loop, a gap goes to Oracle, and the answer revises the intent itself. It is a conceptual analogy, not a formal model of Checkmate.">

Single-loop learning corrects against existing objectives, whereas double-loop learning also questions the assumptions and objectives themselves. Checkmate's distinction between defects and gaps maps onto this concept.

## Typical flow

1. The **Factory** gives a build.
2. In explore mode we fan-out replicants to test the build independently.
3. Replicants raise questions, gaps and defects, and record supporting evidence.
4. Oracle reviews, answers and decides where to route next.
5. Factory receives feedback and makes adjustments.
6. Replicants test again on a new build.

The QA record is kept in one SQLite file, `.checkmate/checkmate.db`. Share custom [project tool recipes](docs/reference.md#add-a-project-tool-recipe) in Git.

## Is it better than bare replicant?

Yes. In terms of raw issue discovery, when using same tools and skills.

<details>
<summary>Click to see the head-to-head comparison</summary>

```
Reference app had 70 known defects. Average of 10 runs each line.

Haiku 5.5 @med on Claude Code
=================== Found  Wall time  Cost
1 bare              30     12 min     $0.33
2 independent       39     19 min     $1.29
3 independent       39     17 min     $1.61
2 cooperating       31     15 min     $0.24
3 cooperating       29     9 min      $0.14
2 managed           35     21 min     $0.27
3 managed           34     17 min     $0.35

GPT 6.1 Terra @med on Pi
=================== Found  Wall time  Cost
1 bare              9      3 min      $0.08
2 independent       11     3 min      $0.17
3 independent       14     3 min      $0.25
2 cooperating       13     4 min      $0.21
3 cooperating       19     3 min      $0.24
2 managed           16     6 min      $0.34
3 managed           24     6 min      $0.39
```

Checkmate by default spawns 2 independent replicants for exploration using harness's default dolls, tools and skills. You can select different levels:

- **Smoke:** 1 independent replicant.
- **Normal:** 2 independent replicants. Findings are merged and cross-checked.
- **Deep:** 3 independent replicants. Findings are merged and cross-checked.

</details><br>

The added complexity and cost of Checkmate also pays off when you need structured, auditable and resumable QA with feedback loops and intent tracking. For simpler setups, replicants with minimal harness are superior in terms of speed and cost. I mean like to 5-10x faster and cheaper, especially with latest frontier Sonnet/Opus or Astra/Sol dolls.

It got increasingly harder not to get in the way of the replicants during exploration so they themselves can wild-roam, with minimal guidance. I've benchmarked hundreds of runs and observed that even simple knock on when to log or how to split inside swarm can downgrade collective ability to uncover issues, and any form of general-purpose hill climbing can silently lead to domain overfit.

I decided to leave it to the end users to fit their skills and tools - while Checkmate focuses on contracts, record and events.

Therefore, Checkmate spawns replicants that are isolated by default, then merges their raw findings and cross checks, so their CoTs stay somewhat _open minded_ during exploration. Same reason why bare harnesses like Pi might outperform Claude Code in open-ended tasks.

## Why so ugly?

There is beauty in all.

## Execution Constraints

Sub-agent tool access differs between interactive plugins and headless CLI delegation:

- **Plugin / Extension sessions:** Replicants in a Claude Code session use the tools and MCP integrations of that session. The clerk has restricted tools.

- **Headless CLI with --allow:** Headless explorations use the supplied tool rules. The host enforces permissions. Pi explorations can use host integrations when the caller omits --allow.

## Plugin:

Claude Code:

```text
/plugin marketplace add dawiddiwad/checkmate
/plugin install checkmate@checkmate
/checkmate:test the change in JIRA-123 at http://127.0.0.1:4173
/checkmate:ui
```

Pi:

```
pi install npm:@xoxoai/checkmate -l
/checkmate test the change in JIRA-123 at http://127.0.0.1:4173
/checkmate-ui
/checkmate-tui
```

`/checkmate-tui` shows the review UI in the Pi terminal, with the amber screen and the scan lines. It uses the keyboard and the mouse, and it shows image and video evidence.

## CLI:

```sh
npm i -g @xoxoai/checkmate
checkmate setup --url http://127.0.0.1:4173 --target shop --build shop-build-1 \
  --data environment --policy "Each run gets fresh data."
checkmate plan open checkout --target shop@1 \
  --objective "Verify checkout totals." --source JIRA-123
checkmate test checkout --build shop-build-1 --allow Read --allow Bash
checkmate status checkout
```

## Documentation

| Topic                     | Read                                             |
| ------------------------- | ------------------------------------------------ |
| Install and a first test  | [Start Checkmate](docs/start.md)                 |
| Local QA as the oracle    | [Local QA with a human oracle](docs/local-qa.md) |
| Factories and CI          | [Use Checkmate from a factory](docs/factory.md)  |
| Commands, states, records | [CLI and record reference](docs/reference.md)    |
| Contributing              | [Develop Checkmate](docs/development.md)         |

## License

[MIT](LICENSE)
