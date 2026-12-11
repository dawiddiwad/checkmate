# The Sodium '84 design system

Sodium '84 (E) is the design system of the Checkmate review UI. Its values are in `plugin/src/ui/tokens.css`. Each component has its stylesheet in `plugin/src/ui/components/`. The classes start with `e84-`.

## Idea

The UI is an amber terminal from 1984. The page is a piece of glass in a dark bezel. All text is VT323 amber. DOS frames give the structure. One colour breaks the amber: cyan. Cyan means that a person is needed.

The effects are a costume. Bloom, scanlines, the vignette, the flicker, and the logo split do not carry information. The layout, the glyphs, and the colour roles stay the same with the effects off.

## Rules

1. **One font, one case.** Use VT323 for everything, at 22 px or larger. The UI shows text in upper case. Write source text in normal case.
2. **Cyan means you.** Use `--needs-you` only for what waits on a person. Do not use cyan for decoration, links, or focus rings. The blocking banner is the one cyan fill at rest. Answer is the one cyan key.
3. **Frames carry structure.** A panel has a 4 px double frame in `--amber`. A group has a 1 px single frame in `--rule`. The title sits on the frame line.
4. **Glyph first, colour second.** Each status has a bracket glyph and a word, for example `[X] Failed`. The stylesheet draws the glyph. Do not type a status glyph in markup.
5. **Dialogs cast a hard shadow.** Use `--block-shadow` on dialogs and `--block-shadow-sm` on filled buttons. Use blur only for bloom.
6. **Shade with blocks.** Draw progress and coverage with `▓` and `░`. Draw boards with `█ X ▒ ? ·`. Do not draw a bar with a gradient.
7. **Bloom on text, split on the logo only.** Text has `--glow-amber` when the effects are on. Filled areas do not glow. Only `e84-logo` has `--glow-logo`.
8. **No top bar.** The prompt line and the F-key bar at the bottom are the only bar.
9. **One line per item.** A list row has one line. Only the selected row can grow.
10. **Most urgent first.** Lists put permission requests first, then what blocks testing, then findings by severity, then approvals and open questions. Answered, deferred, and rejected items come last.

## Tokens

`plugin/src/ui/tokens.css` is the only place for colour, space, size, and font values. `npm run lint:check` fails on a raw colour in another stylesheet. It also fails on a raw length in `gap`, `padding`, or `margin`. Use a `--space`, `--pad`, or `--line` token there.

`npm run lint:check` also fails on:

- A `font-family` that is not `--font-mono` or `--font-sans`, and a `font-weight` that is not 400.
- A `border-radius` that is not `--radius-0`, or `--radius-glass` on the glass.
- A rule for `.e84-app a`. It hides the colours of link components. Give the link a class, or use `:where()`.
- A class of the old look (`sc-…`) in the markup of `plugin/src/ui/`.

| Group  | Tokens                                                                                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ground | `--glass`, `--bezel`, `--panel`, `--hover`                                                                                                                                        |
| Hue    | `--amber`, `--ember`, `--cyan`, `--flare`, `--magenta`                                                                                                                            |
| Role   | `--ink`, `--muted`, `--needs-you`, `--fail`, `--pass`, `--on-fill`, `--rule`, `--rule-faint`, `--focus`                                                                           |
| Effect | `--scanline`, `--vignette`, `--glow-amber`, `--glow-cyan`, `--glow-flare`, `--glow-logo`, `--glow-wire`, `--block-shadow`, `--block-shadow-sm`, `--shadow-ink`, `--clear`         |
| Space  | `--space-1` (4 px), `--space-2` (6 px), `--space-3` (10 px), `--space-4` (14 px), `--space-5` (16 px), `--space-6` (24 px), `--space-7` (40 px), `--space-8` (56 px)              |
| Pad    | `--line` (1 px), `--pad-hair`, `--pad-key`, `--pad-bar`, `--pad-title`, `--pad-frame`, `--pad-frame-lg`, `--pad-dialog`, `--pad-hero`, `--pad-main`, `--pad-head`, `--pad-select` |
| Size   | `--bezel-pad`, `--row-h`, `--plan-row-h`, `--control-h`, `--control-h-lg`, `--fkey-h`, `--cell-sm`, `--cell-lg`, `--rail-w`, `--drawer-w`, `--side-w`, `--cursor-w`               |
| Border | `--frame-double`, `--frame-single`, `--focus-ring`, `--radius-0`, `--radius-glass`                                                                                                |
| Font   | `--font-mono`, `--font-sans` (the same stack)                                                                                                                                     |

The `--pad` tokens hold the fixed distances of the frames, for example the 18 px between a frame line and its content.

The UI loads VT323 from Google Fonts. The font stack falls back to Courier New, so the UI still renders offline.

## Themes and effects

There are two themes. `crt` is the design. `contrast` gives each text a contrast ratio of 7:1 or more and each border 3:1 or more. The `data-theme` attribute of `<html>` sets the theme. The `checkmate_theme` cookie stores it.

The effects have their own switch. `data-effects="off"` on `<html>` removes bloom, scanlines, the vignette, the logo split, and the flicker. `data-effects="on"` keeps them. Without the attribute, the UI follows `prefers-reduced-motion`: it starts with the effects off for a person who asks for reduced motion. The `checkmate_effects` cookie stores the choice.

The prompt line has the two switches: `Theme:CRT` or `Theme:Contrast`, and `FX:On` or `FX:Off`.

## Colour roles

| Role          | Token                    | Use                                           |
| ------------- | ------------------------ | --------------------------------------------- |
| Screen ground | `--glass`                | Everything inside the bezel                   |
| Page ground   | `--bezel`                | Around the glass. No text.                    |
| Field ground  | `--panel`                | Inputs, text areas, code blocks               |
| Hover ground  | `--hover`                | A row, a rail item, or a tile under the mouse |
| Text          | `--ink` (`--amber`)      | Text, frames, and the selection fill          |
| Secondary     | `--muted` (`--ember`)    | IDs, labels, group headers, single frames     |
| Needs you     | `--needs-you` (`--cyan`) | Only what waits on a person                   |
| Failed        | `--fail` (`--flare`)     | Failed, defect, critical                      |

Text on an amber, cyan, flare, or ember fill has `--on-fill`.

## Breakpoints

The design is for a desktop screen from 1280 px to 1440 px wide. A split view gives the UI half of a screen, so each page must also work from 480 px to 1279 px. A stylesheet uses five viewport widths in `@media`: 760 px, 900 px, 901 px, 1279 px, and 1280 px. `npm run lint:check` fails on another width.

| Width                           | Change                                                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1280 px and wider (`min-width`) | An open drawer moves the main frame aside.                                                                                                                                                   |
| 1279 px and narrower            | The prompt line shows short counts.                                                                                                                                                          |
| 901 px to 1279 px               | The side column is a strip below the main frame, and its keys frame hides. An open drawer or viewer covers the main frame.                                                                   |
| 900 px and narrower             | The glass fills the window and the page scrolls. The nav rail is above the main frame, in columns. The drawer is a page. The prompt line and the F-key bar stay at the bottom of the window. |
| 760 px and narrower             | The F-key bar has two rows.                                                                                                                                                                  |

A component depends on the width of its container, not on the viewport. Use a container query for its narrow layout. The scroll area of the main frame and the body of the drawer are the container `main`. A setup form (`e84-setup`) is the container `setup`.

| Container width         | Change                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main`, 860 px or less  | A split (`e84-split`) stacks. A table without row headings shows each row as a block, and each cell shows its column heading. `client/tables.js` sets the headings. |
| `main`, 760 px or less  | The chat workspace shows one pane.                                                                                                                                  |
| `main`, 700 px or less  | A list row shows its mark and its title. The highlighted row shows the full title and its details.                                                                  |
| `setup`, 720 px or less | A form row has one column.                                                                                                                                          |

The plans list hides its cover and board columns in steps, and has its own widths in `plan-tile.css`.

## Page shell

`layout.ts` builds each page: `body.e84-app.e84-bezel`, then `.e84-glass.e84-crt`, then `.e84-main` with the optional nav rail and the main frame. The prompt line (`e84-prompt`) and the F-key bar (`e84-fbar`) come after `.e84-main`.

- The main frame is `main.e84-frame`. Its `h1.e84-frame__title` shows the `frame` of the page, or the path of the page.
- `.e84-frame__scroll` holds the page body. It is the scroll container of the page. It has the side padding `--e84-pad`.
- A frame with a floating title has no `overflow` value of `hidden`. Put the overflow on an inner element.
- `e84-bleed` lets a child reach the frame line.
- When `[data-scroll]` has more content below, `client/scroll-mark.js` sets `is-more` on it. The frame then shows `▼ More` at the bottom. Do not clip a row to fit the frame. Let the frame scroll.

## Names in the UI

Use Replicants for test agents and Dolls for the harness model choices in display text and user guides. Keep route names, form fields, `data-*` hooks, stored values, and CLI flags. For example, the `tester` lease allocation means one resource per replicant.

## Status language

| State                 | Glyph  | Class                | Word                      |
| --------------------- | ------ | -------------------- | ------------------------- |
| Testing, running      | `[~]`  | `e84-mark--testing`  | Testing                   |
| Passed, accepted      | `[█]`  | `e84-mark--accepted` | Passed, Accepted          |
| Failed, defect        | `[X]`  | `e84-mark--failed`   | Failed, Defect            |
| Blocks, waits on you  | `[!]`  | `e84-mark--blocks`   | Blocks, Needs approval    |
| Waits on someone else | `[:]`  | `e84-mark--waiting`  | Waiting, Requested, Taken |
| Approve               | `[!]`  | `e84-mark--approve`  | Approve                   |
| Finding, triage       | `[?]`  | `e84-mark--triage`   | Finding, Needs triage     |
| Question, open        | `[Q]`  | `e84-mark--question` | Question, Open            |
| Not run               | `[ ]`  | `e84-mark--notrun`   | Not run                   |
| Stopped, interrupted  | `[-]`  | `e84-mark--stopped`  | Stopped                   |
| Critical              | `[XX]` | `e84-mark--critical` | Critical                  |

Blocks and Approve share `[!]`. The group header and the word tell them apart. A list that mixes kinds shows the word (`e84-list--words`).

Cyan is only for what waits on the person. A state that waits on another turn, a lease, a route, or a consumer is Waiting: amber `[:]`. A work that failed or expired and returns to the person shows `[X]`. Only its action is cyan. A gap or question that is resolved shows its word with no glyph (`settledWord`).

CSS draws the filled block in `[█]` as a box in `::after` (`glyph.css`). The glyph does not depend on the width of `█` in the font.

A truncated line never hides a state word or the name of who holds it. Cut only the subject, and put the full text in the `title` attribute. A work ID shows as `shortId`: the first 6 and the last 4 characters, with the full ID in the `title` attribute. The work page shows the full ID.

Board cells: `e84-cell--pass` (`█`), `e84-cell--fail` (`X`), `e84-cell--run` (`▒`), `e84-cell--you` (`?`), and `e84-cell--none` (`·`).

Call `statusMark`, `statusWord`, `wordMark`, `markGlyph`, or `boardCell`. Do not write these classes by hand.

## State classes

The client sets these classes. A stylesheet reads them. Do not use them for a look that the server knows.

| Class        | Meaning                                              |
| ------------ | ---------------------------------------------------- |
| `is-sel`     | The row that the arrow keys highlight. An amber bar. |
| `is-open`    | The row that is open in the drawer. `◄ Examine`.     |
| `is-many`    | The options of the row do not fit on its line.       |
| `is-picked`  | The row is in the selection for a bulk action.       |
| `is-off`     | The live connection is down.                         |
| `is-keys-on` | The nav rail shows the keys of the builds.           |

## Components

Each component is one function in `plugin/src/ui/components/<name>.ts`, with its rules in `<name>.css` and its catalogue examples in `<name>.catalogue.ts`.

| Component      | Function                                                                             | Classes                                                             |
| -------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Frame          | `frame`, `sectionHeading`                                                            | `e84-frame`, `e84-frame--single`, `e84-frame__title`, `e84-section` |
| Status mark    | `statusMark`, `wordMark`, `statusCounts`                                             | `e84-status`, `e84-mark--*`, `e84-word`                             |
| Board          | `boardCell`, `board`, `boardKey`, `resultCell`                                       | `e84-board`, `e84-cell--*`, `e84-legend`                            |
| Button         | `button`, `optionButton`, `formButton`                                               | `e84-btn`, `--primary`, `--needs-you`, `--danger`, `--quiet`        |
| Key            | `key`                                                                                | `e84-key`, `e84-hint`, `e84-hints`                                  |
| List row       | `listRow`, `groupHeader`, `listPageRow`                                              | `e84-list`, `e84-group`, `e84-row`, `e84-recipe`                    |
| Plan row       | `planTile`, `newChangeTile`                                                          | `e84-planrow`, `e84-plan`                                           |
| Metric         | `metrics`                                                                            | `e84-metric`, `e84-metric--hot`                                     |
| Banner         | `blockingBanner`                                                                     | `e84-banner`, `e84-banner--bar`                                     |
| Notice         | `notice`                                                                             | `e84-notice`, `--info`, `--warn`, `--error`, `--toast`              |
| Nav rail       | `navRail`, `railRow`                                                                 | `e84-rail`, `e84-rail__item`                                        |
| Status bar     | `statusBar`                                                                          | `e84-prompt`, `e84-fbar`, `e84-fkey`                                |
| Brand          | `brand`, `logo`                                                                      | `e84-brand`, `e84-logo`                                             |
| Drawer         | `drawer`, `drawerHead`                                                               | `e84-drawer`, `e84-options`                                         |
| Page heading   | `heading`, `crumbBar`                                                                | `e84-heading`, `e84-statline`, `e84-actions`, `e84-crumb`           |
| Facts          | `facts`, `recordFacts`                                                               | `e84-facts`                                                         |
| Field          | `field`, `textInput`, `textArea`                                                     | `e84-field`, `e84-input`, `e84-setup`, `e84-toggle`, `e84-check`    |
| Radio group    | `radioGroup`                                                                         | `e84-radios`, `e84-radio`                                           |
| Data table     | `dataTable`, `tableRow`                                                              | `e84-table`, `e84-tablewrap`, `e84-filters`, `e84-pager`            |
| Tabs           | `pageTabs`, `jumpLinks`                                                              | `e84-tabs`, `e84-tabs--bios`, `e84-tab`                             |
| Fold           | `fold`                                                                               | `e84-fold`                                                          |
| Empty state    | `emptyNotice`, `emptyLine`                                                           | `e84-empty`                                                         |
| Menu           | `downloadMenu`                                                                       | `e84-menu`                                                          |
| Find palette   | `findPalette`                                                                        | `e84-find`                                                          |
| Confirm dialog | `confirmDialog`                                                                      | `e84-dialog`, `e84-dialog--danger`                                  |
| Keys help      | `keysHelp`                                                                           | `e84-dialog--keys`, `e84-keys`                                      |
| Bulk bar       | `bulkBar`                                                                            | `e84-bulk`                                                          |
| Evidence       | `evidenceList`, `evidenceFiles`, `evidencePane`, `evidenceOpener`, `evidenceOverlay` | `e84-evidence`, `e84-files`, `e84-file`                             |
| Chat turn      | `chatTurn`                                                                           | `e84-turn`, `e84-chatlist`, `e84-chatitem`                          |
| Composer       | `composer`                                                                           | `e84-composer`                                                      |
| Replicant card | `testerCard`, `timeline`                                                             | `e84-tcard`, `e84-phases`, `e84-timeline`, `e84-step`               |
| Instance card  | `instanceCard`, `instanceCards`                                                      | `e84-target`, `e84-instances`, `e84-instance`                       |
| Reference chip | `referenceChip`, `referenceList`                                                     | `e84-ref`, `e84-ref__link`, `e84-refs`                              |
| Test steps     | `testSteps`                                                                          | `e84-steps`, `e84-steps__item`, `e84-steps__checks`                 |
| List editor    | `listEditor`, `listItem`                                                             | `e84-list-ed`, `e84-list-ed__item`, `e84-list-ed__head`             |
| Record row     | `recordRow`, `recordAction`, `recordForm`                                            | `e84-record-row`, `e84-edit`, `e84-edit__save`                      |
| Delete dialog  | `deleteDialog`, `undoNotice`                                                         | `e84-dialog--danger`, `e84-delete`, `e84-undo`                      |

## Text

- Long text is in normal case: answers, descriptions, help, finding text, quotes, and code. Use `e84-lower`, `e84-prose`, `e84-note`, `e84-lede`, or `e84-field__help`.
- Titles are 30 px: the frame title, `e84-heading__title`, and `e84-drawer__question`. Other text is 22 px.
- Show the number first, then the word. Metrics have two digits (`04`). Use `—` for a value that is not known.

## Setup pages

Settings, a new change, a new target, and your name are setup pages. A setup page looks like a BIOS setup utility.

- The tab strip is `e84-tabs--bios`.
- Each setting is a row (`e84-setup__row`): the label with a dotted leader, the control, and a short help.
- Each row has a real `label` and a real control.
- A side panel (`e84-setuphelp`) shows the help of the page and the keys.
- Each group has its own Save button.

## Work and record

A page shows the open work first and the record after it.

- The plan page shows the banner, the objective, the open questions, and the runs. A plan that waits for approval shows its decision there.
- The other sections are the record: approval, rules, tests, requirements, claims, answered questions, decisions, explorations, and versions. A plan that waits for approval opens the sections that the approver must read.
- A section with no entries does not show. Its tab does not show.
- The selected row shows its options on a line below its title.

## Service pages

The service pages show work, leases, and routes. The design has no screen for them. They use the nearest patterns.

- The work page (`/work/<workId>`) is a record, like a question in the drawer. Its facts, events, and leases are data tables. Take, Report, Finish, Fail, Give back, and Stop are numbered options. A work that waits for a person and that nobody holds is cyan.
- The work page frame shows the work type and the subject, for example `ORACLE.ANSWER · CHECKOUT`. The work ID is a fact.
- Activity shows the open work and the leases before the runs. Each is a data table under a group header. The leases have the subgroups Held, Waiting, and Refused. In an open work row, who and when are on one line. Other facts are on one dimmed second line.
- Settings › Services is a setup page. QA, Factory, Oracle, Work types, and Next work each have their own Save button.
- Next work shows each link as a toggle row. When a link is on, a warning notice names the links that are on and says that a link starts paid agent work. When all links are off, an info notice says so.
- A work that a link requested shows the fact Requested by a link, with the link label. The plan record has a Links section: a data table of each link, the work after which it ran, and the work it requested or why it requested none.
- The QA work and Factory work of a plan are a single frame with the loop state, the reasons, and numbered options. A request that is open shows Open work instead of the request button.
- A work that someone holds, that failed, or that expired shows a notice on the record that it decides.

## Keys

Every action has a key, shown in brackets before its word. The prompt line shows at most three key hints.

- F1 to F10 press the keys of the F-key bar: 1 Help, 2 Plans, 3 Runs, 4 Chats, 5 Modem, 6 Log, 7 Find, 8 Answer, 9 Setup, 10 Quit. Modem is the activity page. Answer opens what waits on you. Quit leaves the current view.
- The arrows move. Up and Down move the highlight. J and K do the same. Right goes one step deeper. Left goes one step back.
- The highlight crosses the section headings. `[` and `]` go to the first row of the previous or next section.
- Home and End go to the first and the last row of the current level. Page Up and Page Down move ten rows.
- On a Setup page, F9 opens the next Setup page.
- On an open item, N and P open the next and previous item of its list. Left goes back to the row of the item that is open.
- Tab moves between the regions. The navigator and the list each keep one Tab stop, at the highlighted row or the current view.
- E edits the latest plan revision, a plan request with no revision, or the target on a target page.
- In an edit form, Ctrl+Enter saves. Alt+Enter adds an item after the current item of a list, Alt+↑ and Alt+↓ move it, and Alt+Delete removes it. Esc leaves the field, and Esc again leaves the page.
- A list item with a `summary` folds to one line (`data-fold`). The focus opens it. → opens and ← closes it on its line. Esc in its fields goes to its line.
- After an archive, U undoes it while the notice shows.
- Each row of the plan page is a row: a gap, a question, a run, a rule, a test, a claim, a decision, an exploration, and a version. A version row opens that revision.
- The numbers decide. A number chooses the option with that key. The options belong to the highlighted record, or to the open record in the drawer.
- A record is decided where it is. A question, a finding, a run, and a plan each have their decision in the row or in the drawer. The full run or plan is one link away.
- An option that records a decision with one key asks first. The question shows the text that Checkmate records. Enter records it, and Esc records nothing. An option that only defers does not ask.
- On a page that waits for a decision, the decisions have the numbers. A number goes to the rationale when the decision needs one. Ctrl+Enter in the rationale goes to the numbered decisions.
- A number never records a decision that needs a rationale without the rationale and a confirmation.
- Space selects the highlighted row. Shift+↑ and Shift+↓ select the rows on the way. While a selection is present, the selection bar stays at the bottom of the list frame, above the counts line, on every list of the plan page. The numbers choose the actions of the selection bar until you clear the selection. Esc clears the selection. The prompt line keeps the selection hint first.
- A closed section acts as a row: Right opens it, Left closes it, Enter opens or closes it, and Left on a closed section goes back.
- Evidence opens in two steps: first the preview, then the full view. An evidence tile shows its preview in the list, so Enter or Right on the tile opens the full view. A file row of a record has no preview, so Enter or Right opens the evidence panel with the preview of the file, and Enter or Right again opens the full view. `evidenceOpener` makes the opener of every place, so the full view cannot differ per page. In the full view, Up and Down, J and K, or N and P show the previous or next evidence of the page. Left or Esc closes the full view, and the highlight returns to the preview of the same file. Left or Esc again returns to the list. The key bar tells what the next key does: preview, full view, or back to the preview.

## Evidence

Checkmate reads the bytes of a file to choose how to show it. The file extension alone does not decide.

| Kind   | Tile                                            | Full view                                    |
| ------ | ----------------------------------------------- | -------------------------------------------- |
| Text   | The first 200 lines, then a note with the count | The first 5000 lines, then a note            |
| HTML   | The page in a sandboxed frame                   | The source as text                           |
| Image  | The image                                       | The image at full size, with scroll and zoom |
| Video  | The first frame with a play mark                | A player with controls                       |
| Binary | The kind, the size, and Download                | The same note. Checkmate shows no bytes      |

Text is valid UTF-8, or UTF-16 with a byte order mark, with no NUL byte. A file with no extension or an unknown extension is text when its bytes are text.

## Accessibility

- In the `crt` theme, text and background pairs meet a 4.5:1 contrast ratio. In the `contrast` theme, they meet 7:1. Control borders meet 3:1. `--rule-faint` is a decorative line and carries no information.
- Every interactive element shows the dotted 2 px `--focus` ring on `:focus-visible`. Inside a fill, the ring is dark. Rows that the arrow keys move through (`[data-row]`, `[data-nav]`, `[data-sub]`, `[data-vfile]`, and an evidence tile) show `is-sel` instead. A section heading and a list item without a row style keep the focus ring.
- A status never relies on colour alone. It always has a glyph and a word.
- The stylesheet draws the glyphs and the frame characters. A screen reader reads the words only.
- The cursor can blink. The blink and the flicker stop under `prefers-reduced-motion`.
