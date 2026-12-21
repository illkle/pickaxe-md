# pickaxe-md · Obsidian editor parity

The target is the experience of writing Markdown in Obsidian’s [Live Preview and Source modes][modes]. The table covers the editing surface, including interactions that need data from the host application. Each feature links to the relevant Obsidian Help page. The [Obsidian Flavored Markdown overview][ofm] provides a cross-check for syntax coverage.

**Effort** estimates the complexity of implementing the full behavior in CodeMirror 6, from 1 (local styling) to 5 (interactive documents inside the editor). The ordering leaves release priorities open.

- ✅ **Done** — The feature works as described.
- 🟡 **Partial** — Some behavior is implemented. The last column explains what remains.
- 🔵 **Planned** — Included in the roadmap without a fixed delivery date. This is the default for new features.
- ⚪ **Not planned** — Temporarily out of scope. Use this status only with explicit approval from the project owner.

| Effort | Obsidian editor capability | Status | What works or remains |
| --- | --- | --- | --- |
| 1 | [Bold and italic][syntax] | ✅ Done | Both asterisk and underscore forms, including nested emphasis. |
| 1 | [Inline code][syntax] | ✅ Done | Hide matching backtick runs and keep the contents literal. Unfinished single and double backticks stop at the line break. Longer inline runs can continue through the paragraph. |
| 1 | [Headings][syntax] | ✅ Done | Apply H1–H6 sizing from the first `#`. Keep empty markers visible and hide opening and closing hashes on inactive headings with text. |
| 1 | [Escaped punctuation][syntax] | ✅ Done | Hide the escape backslash in preview and show it on active lines. |
| 1 | [Strikethrough][syntax] | ✅ Done | Render text between paired `~~` markers with a line through it. |
| 1 | [Horizontal rules][syntax] | ✅ Done | Replace parsed thematic breaks with dividers. List markers and Setext underlines stay distinct. |
| 1 | [Editor display options][settings] | ✅ Done | Configure line numbers, readable width in characters, tab width, automatic or fixed writing direction, and spellcheck. |
| 1 | [Source mode][modes] | ✅ Done | Show raw Markdown with typography and syntax colors while preserving the document, selection and folds. |
| 2 | [Live Preview reveal][modes] | ✅ Done | Reveal touching inline spans together, including unfinished markup. Leave separated spans and task labels in preview. Delay marker reveal until a drag finishes. Select complete pairs on double-click and lines on triple-click. |
| 2 | [Multiple cursors][cursors] | ✅ Done | Alt/Option-click to add cursors, Shift-Alt-drag or middle-button drag for a rectangle, and Escape to simplify the selection. |
| 2 | [Bulleted, numbered, and nested lists][syntax] | ✅ Done | Preview bullets and explicit numbers, keeping the original nesting. Editing commands are tracked separately. |
| 2 | [Task list checkboxes][syntax] | ✅ Done | Recognize a single UTF-16 code unit between brackets followed by whitespace. Space is unchecked. Non-space symbols are checked. Only `x` and `X` cross out the label. A single space joins the checkbox to the list marker. Extra spaces or a tab keep the bullet visible. Undo restores the original marker. |
| 2 | [Highlights][syntax] | ✅ Done | Render `==text==` with a default color or a red, orange, yellow, green, blue, or purple circle or square prefix. |
| 2 | [Inline and block comments][syntax] | ✅ Done | Keep `%%` comments visible and editable across blank lines. Render nested Markdown within the dimmed comment and keep the delimiters visible. |
| 2 | [Blockquotes][syntax] | ✅ Done | Keep quote bars aligned across wrapped text, nesting, and continuation lines. Retain the bars when revealing markers on the active line. |
| 2 | [Tags][tags] | ✅ Done | Recognize Unicode and nested tags, exclude numeric-only tags, and pass clicks and modifier state to the host. Complete tags and nested paths from an optional host index. |
| 2 | [External links][syntax] | ✅ Done | Style labels, reference links and definitions, bare URLs, and email addresses. Drag rendered links to copy the URL. Reveal destinations for editing and delegate preview clicks, middle-clicks and Ctrl/Cmd-clicks to the host. |
| 2 | [Automatic pairing][settings] | ✅ Done | Pair brackets, quotes, and Markdown delimiters when typing or wrapping a selection. |
| 2 | [Indentation guides][settings] | ✅ Done | Draw a vertical guide for each parent list level across wrapped lines. |
| 2 | [Basic editing shortcuts][shortcuts] | ✅ Done | Use CodeMirror history and navigation, native clipboard handling, bold, italic, comments, links, task toggles and line deletion. Hosts can opt out. |
| 3 | [Text context menu and commands][shortcuts] | ✅ Done | Right-click or Shift+F10 to format text, change paragraph styles and insert blocks. Show checks for active styles, highlight colors and heading levels. Edit links and tags, copy URLs and remove an unshared footnote with its reference. Customize items, supply optional commands or render the host menu. |
| 3 | [Smart lists][settings] | ✅ Done | Enter continues bullets, numbers, quotes and tasks or exits an empty item. Shift-Enter keeps label alignment. Tab at a caret and Shift-Tab move whole items. Tab on a selection leaves unselected children in place. Renumber affected siblings in a single undo step. |
| 3 | [Heading and indentation folding][folding] | ✅ Done | Show arrows on hover and keep collapsed markers visible. Cross an ellipsis in one cursor step. Fold headings, lists and indented text, including code. Support Fold more, Fold less and nested folds. Preserve the selection and folds across mode switches. |
| 3 | [Code blocks][syntax] | ✅ Done | Style fenced and indented blocks, including fences in list items. At a quote margin, keep the fences visible and treat the content as inline code. Highlight tokens with a host-supplied language. Reveal both fences while editing the body. Copy from the language label, preserving indentation and blank lines. |
| 3 | [Highlight color picker][syntax] | ✅ Done | Open the color menu from the swatch at the start of an active highlight. Change or remove just the color prefix with one undoable edit. |
| 3 | [Internal links and display text][links] | ✅ Done | Render wiki aliases and relative Markdown paths. Drag a link to insert its target or host-generated Markdown. Delegate preview clicks and modified clicks on raw links to the host. |
| 3 | [Heading and block references][links] | ✅ Done | Resolve local heading chains and block IDs. Send the path, headings and block ID to the host for cross-note links. |
| 3 | [Footnotes][syntax] | ✅ Done | Connect named and numeric references to definitions with indented continuations. Support inline notes, Ctrl/Cmd-click navigation and inserting numbered references with definitions. |
| 3 | [Callout formatting][callouts] | ✅ Done | Render types, icons, formatted or default titles, and title-only callouts. Show paragraphs, lists, live task checkboxes, nested quotes, headings, dividers, code, tables, host-resolved images, local footnotes and approved HTML inside the body. Insert a callout around selected lines. Use the context menu to change a type, including custom names, or unwrap the outer callout. |
| 3 | [Images][embeds] | ✅ Done | Resolve Markdown and wiki images with optional width and height via the host. Select pictures with the keyboard or mouse, edit a path or label, resize or reset, copy, cut and zoom. Customize image menus in notes and active cells. Handle missing images, delayed delivery and cancellation. |
| 3 | [Properties display][properties] | ⚪ Not planned | Distinguish frontmatter from ordinary Markdown and support visible, hidden, and raw YAML modes. |
| 4 | [Nested and foldable callouts][callouts] | ✅ Done | Click the title to toggle. Keep the parent background and padding around nested blocks. Click the body to select the outer Markdown or drag across paragraphs and footnotes to select rendered text. Drags from outside snap to the block boundaries. Keep independent fold states with initial + and - markers and preserve them when text moves. |
| 4 | [Internal link suggestions][links] | ✅ Done | Query the host for files, headings, blocks and aliases. Use Tab to continue a wiki path or select an alias, Enter to accept a suggestion, and Shift+Enter to keep the typed target. Support Markdown links and suggestions inside table cells. |
| 4 | [Linked file previews][links] | ✅ Done | Hold Cmd or Ctrl before or after entering a link in Live Preview, Source and tables. Show host text or elements, keep the card open while crossing into it, and cancel stale requests. Footnotes use local definitions. |
| 4 | [HTML paste and drop][settings] | ✅ Done | Convert inline formatting, nested lists, tasks, code and simple HTML tables to Markdown. Allow plain paste. Preserve ordinary text when HTML is unavailable. |
| 4 | [HTML in notes][html] | ✅ Done | Render approved HTML through a restricted DOMPurify allowlist. Support line breaks, dividers, multi-paragraph blocks, disclosures, links and an edit button. Keep Markdown inside HTML widgets literal. |
| 4 | [Math][advanced] | ⚪ Not planned | Render inline and display math through an optional renderer. Reveal source and handle incomplete expressions. |
| 4 | [Mermaid diagrams][advanced] | ⚪ Not planned | Render fenced diagrams with an optional renderer, including internal links and invalid input handling. |
| 4 | [Audio and PDF embeds][embeds] | ⚪ Not planned | Support playback and PDF page and height parameters through host-provided resources. |
| 4 | [Table display][advanced] | ✅ Done | Render top-level pipe tables with alignment, empty cells, inline formatting, wiki paths, footnotes, entities, hidden comments and escaped pipes in links and images. Include Markdown and wiki images when the host supplies a resolver. Reveal Markdown on demand. |
| 5 | [Embedded notes and fragments][embeds] | ⚪ Not planned | Show live content from another note, heading, list, or block. Refresh on changes and guard against recursive embeds. |
| 5 | [Typed property editing][properties] | ⚪ Not planned | Edit text, lists, numbers, checkboxes, dates, date-times, and tags with keyboard navigation and localized YAML edits. |
| 5 | [Visual table editing][advanced] | ✅ Done | Edit inline Markdown in a cell, navigate with arrows, Tab and Enter, insert `<br>` with Shift-Enter, and select rectangles. Copy, cut, paste, clear and delete selections. Align, insert, duplicate, drag, remove and sort rows or columns. Format cell ranges, apply colors and activate links inside cells. Customize or replace the context menu for a cell, its text, a rectangle or a row or column grip. Expose link and tag targets with positions in the decoded cell text. Apply custom cell transformations in one step in the parent history. Preserve padding by default, or use `createTables({ formatting: "obsidian" })` to align columns on cell entry and edits. |

## Integration boundaries

- **Document.** CodeMirror owns the text. Rendering and mode changes preserve the source. Editing must preserve unrelated text, including unknown syntax. The optional Obsidian table formatting mode can reformat a grid on cell entry.
- **Package.** The root engine stays independent of all features. `pickaxe-md/core` collects everyday formatting and the Markdown parser. Tables, math, diagrams, and other heavy features belong in separate imports.
- **Application.** The host owns storage, encoding, file titles, link resolution, indexes, permissions, and network access. The library stays independent of UI frameworks and vault layouts.
- **Scope.** Standalone Reading view, workspace panes, graph, sync, and plugin compatibility sit outside this editor inventory.

## Verification

Done means the behavior in the last column is implemented. A passing scenario establishes parity for those inputs, positions and commands. New combinations of markup, keyboard layouts, browser engines and fonts still need comparison.

| Command | Checks |
| --- | --- |
| `npm test` | Markdown preservation, syntax, changes, undo, module isolation and package boundaries |
| `npm run test:browser` | Real keyboard, pointer, clipboard, focus and layout tests in Chrome |
| `npm run test:parity` | Recorded Obsidian navigation in Live Preview and Source on macOS, with Markdown and both selection endpoints checked after every key |
| `npm run test:obsidian` | Optional keystroke comparison with a locally installed Obsidian 1.15.1 renderer |
| `npm run bench`, `npm run test:size`, `npm run test:memory` | [Performance, bundle budgets and editor teardown](test/PERFORMANCE.md) |
| `npm pack` followed by `node scripts/check-package.mjs` | Local installation of the ESM files and type declarations in a clean consumer |

See [verification notes and known differences](test/PARITY.md) for the reference setup, fixtures and results. The two main compatibility choices are [deletion toward folded text](README.md#folding) and [automatic table alignment](README.md#table-selection-and-context-menus). The defaults protect hidden text and preserve source spacing. Hosts can choose Obsidian’s behavior separately for each.

[modes]: https://obsidian.md/help/edit-and-read
[ofm]: https://obsidian.md/help/obsidian-flavored-markdown
[syntax]: https://obsidian.md/help/syntax
[advanced]: https://obsidian.md/help/advanced-syntax
[settings]: https://obsidian.md/help/settings
[shortcuts]: https://obsidian.md/help/editing-shortcuts
[cursors]: https://obsidian.md/help/multiple-cursors
[folding]: https://obsidian.md/help/folding
[callouts]: https://obsidian.md/help/callouts
[tags]: https://obsidian.md/help/tags
[links]: https://obsidian.md/help/links
[embeds]: https://obsidian.md/help/embeds
[properties]: https://obsidian.md/help/properties
[html]: https://obsidian.md/help/html
