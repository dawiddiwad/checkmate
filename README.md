#### □ □ ■ □

# Checkmate

### The QA system of record for an agent software factory.

[![npm version](https://img.shields.io/npm/v/%40xoxoai%2Fcheckmate)](https://www.npmjs.com/package/@xoxoai/checkmate)

Checkmate turns a ticket into tests that an agent can run. It records the open questions, guides each test run, and keeps the evidence and every decision in one database. Agents and people read and write that record.

<img src="docs/img/loop.svg" width="880" alt="The double loop. A ticket goes to QA in one of two ways. In plan mode, QA writes the permanent tests from the ticket, then tests the build. In explore mode, a swarm of replicants (testers) tests the build with no plan first. In the intent loop, a gap goes to the oracle, and the answer makes a new plan revision. In the build loop, a defect goes to the factory, and the fix comes as a new build. In explore mode, when no gap and no defect is open, the oracle promotes the tests to permanent tests.">

The Human review UI shows what waits for you: the evidence, findings and gaps. You can also chat with your harness directly.

<img src="https://raw.githubusercontent.com/dawiddiwad/checkmate/1312b13c1338dc8899f6d14c11e78693fdfa954b/ui/plans.webp" width="1440" alt="The Plans list: each plan with its state, its board of rules against the last builds, and the next step.">

<img src="https://raw.githubusercontent.com/dawiddiwad/checkmate/1312b13c1338dc8899f6d14c11e78693fdfa954b/ui/plan-needs.webp" width="1440" alt="Needs you on a plan: the questions that block testing, the findings, and the approvals.">

<img src="https://raw.githubusercontent.com/dawiddiwad/checkmate/f245d032365ed7c38a24fd2664ad2c7407346aa4/ui/plan-rule-evidence.webp" width="1440" alt="One rule of a plan: the rule tree with one rule open, the question and the defect for that rule, and the evidence of the defect with its files and a preview of the first screenshot.">

<img src="https://raw.githubusercontent.com/dawiddiwad/checkmate/1312b13c1338dc8899f6d14c11e78693fdfa954b/ui/run.webp" width="1440" alt="A run: completion, coverage, the checks that did not pass, the tests, and the decision panel.">

## In one minute

- **QA** turns a ticket into rules, tests, and open gaps, and tests each build. Code compares each check with its expected value.
- The **oracle** answers gaps, approves plans, accepts results, and promotes tests. It is an agent or a person.

In Settings > Services, you can route Oracle work to Claude Code or Pi. This option requires confirmation. The built-in AI Oracle reads the records and makes the decision. A person still starts promotion. See [Oracle routes](docs/design/services.md#23-the-three-services-and-the-assistant).

- The **factory** builds the code and starts the app.
- Checkmate starts the QA workers and the testers through Claude Code or Pi. It does not change code or start the app.
- The QA record is kept in one SQLite file, `.checkmate/checkmate.db`. Share [project tool recipes](docs/reference.md#add-a-project-tool-recipe) in Git.

## Core Idea

Traditional control systems might regulate temperature, aircraft altitude or motor speed. The Checkmate-enabled factory attempts to regulate something much more abstract: the alignment of software behavior with human intent.

QA sits at the center of the agentic dev lifecycle and indirectly drives each iteration through contracts, policies and a system of record, instead of being an afterthought at the end.

Early evidence shows that it helps the agentic loops to self-align better with true intent.

<img src="docs/img/control-loop.svg" width="880" alt="The core idea, as a closed-loop control analogy. Intent is the reference. The factory is the controller. The software is the actual state. Checkmate QA measures the divergence. In the build loop, a defect goes back to the factory, which corrects the software. In the intent loop, a gap goes to the oracle, and the answer revises the intent itself. It is a conceptual analogy, not a formal model of Checkmate.">

At core it is a double-loop system. It is inspired by TDD/BDD concepts applied with a twist specific to the agentic era.

A conventional control system usually attempts to minimize the difference between its output and a given reference value. But software development is different: often we discover that the reference value itself is wrong, and sometimes only after probing the system with tests and experiments. Chris Argyris and Donald Schön described a similar distinction in organizational learning. Single-loop learning corrects actions against existing objectives, whereas double-loop learning also questions the assumptions and objectives themselves.

Checkmate's distinction between defects and gaps maps onto this concept.

Front-loading QA like this has clear benefits:

- **Catches gaps and ambiguities early:** Defects and missing edge cases surface where agentic development is most critical, as the core idea becomes exponentially harder to adjust for agents with each commit.
- **Sharpens requirements, reduces friction:** Planned features often become simpler - or some even turn out to be redundant - keeping the intent that matters.
- **Lowers delivery costs:** Teams stay focused on real business needs and waste less time on late-stage or post-release fixes.

## Limitations

- **CLI runs with `--allow` don't inherit host tools:** In the Claude Code plugin, testers inherit the tools of your host session, including its integrations (such as a Jira MCP server); only the clerk is limited to `Read` and `Write`. In Pi, explorers use the tools and MCP servers configured in your host. In a CLI run that passes `--allow`, explorers only get the tools you explicitly pass and cannot ask for more.
- **Give the sources first, unless you accept the above limitations:** Because of those tool limits, read Jira tickets and other external sources in your host session, and give them to the plan as sources before the explorers and testers start.

## Solo mode: Claude Code or Pi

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
/checkmate test the change using checkmate in JIRA-123 at http://127.0.0.1:4173
/checkmate-ui
```

You are the oracle. The plugin and the extension ship the CLI. See [Start Checkmate](docs/start.md#use-a-host-plugin).

## Team mode: the CLI in a factory or CI

```sh
npm i -g @xoxoai/checkmate
checkmate setup --url http://127.0.0.1:4173 --target shop \
  --data environment --policy "Each run gets fresh data."
checkmate plan open checkout --target shop@1 \
  --objective "Verify checkout totals." --source JIRA-123
checkmate test checkout --build shop-build-1 --allow Read --allow Bash
checkmate status checkout
```

The plan explores at once. Explore again until the rules are clean, then promote the tests. To write the tests from the ticket after a build, open the plan with `--mode plan`. See [Choose the mode of a plan](docs/factory.md#choose-the-mode-of-a-plan).

For pipelines, see [Exit codes](docs/factory.md#exit-codes-for-a-pipeline). Both modes need Node.js 24.12.0 or later, and Claude Code or Pi: [Requirements](docs/start.md#requirements).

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
