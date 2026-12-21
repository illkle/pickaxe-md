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
| 2 | [Task list checkboxes][syntax] | ✅ Done | Recognize a single UTF-16 code unit between brackets followed by whitespace. Space is unchecked. Non-space symbols are checked. Only `x` and `X` cross out the label. Undo restores the original marker. |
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
| 3 | [Code blocks][syntax] | ✅ Done | Style fenced and indented blocks, including fences in list items. Highlight tokens with a host-supplied language. Reveal both fences while editing the body. Copy from the language label, preserving indentation and blank lines. |
| 3 | [Highlight color picker][syntax] | ✅ Done | Open the color menu from the swatch at the start of an active highlight. Change or remove just the color prefix with one undoable edit. |
| 3 | [Internal links and display text][links] | ✅ Done | Render wiki aliases and relative Markdown paths. Drag a link to insert its target or host-generated Markdown. Delegate preview clicks and modified clicks on raw links to the host. |
| 3 | [Heading and block references][links] | ✅ Done | Resolve local heading chains and block IDs. Send the path, headings and block ID to the host for cross-note links. |
| 3 | [Footnotes][syntax] | ✅ Done | Connect named and numeric references to definitions with indented continuations. Support inline notes, Ctrl/Cmd-click navigation and inserting numbered references with definitions. |
| 3 | [Callout formatting][callouts] | ✅ Done | Render types, icons, formatted or default titles, and title-only callouts. Show paragraphs, lists, live task checkboxes, nested quotes, headings, dividers, code, tables, local footnotes and approved HTML inside the body. Insert a callout around selected lines. Use the context menu to change a type, including custom names, or unwrap the outer callout. |
| 3 | [Images][embeds] | ✅ Done | Resolve Markdown and wiki images with optional width and height via the host. Select pictures with the keyboard or mouse, edit a path or label, resize or reset, copy, cut and zoom. Customize image menus in notes and active cells. Handle missing images, delayed delivery and cancellation. |
| 3 | [Properties display][properties] | ⚪ Not planned | Distinguish frontmatter from ordinary Markdown and support visible, hidden, and raw YAML modes. |
| 4 | [Nested and foldable callouts][callouts] | ✅ Done | Click the title to toggle. Keep the parent background and padding around nested blocks. Click the body to select the outer Markdown or drag inside to select rendered text. Drags from outside snap to the block boundaries. Keep independent fold states with initial + and - markers and preserve them when text moves. |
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

Run `npm test` for document preservation, parser integration, selection reveal, task edits, and module isolation. Run `npm run test:browser` with Google Chrome installed for typing, multiple cursors, link activation, undo, and mode switching.

The comparison uses [the same Markdown note](test/fixtures/Compare.md) in both editors. Open the file in Live Preview with the default Obsidian theme, a 16 px text size, and enough width to avoid wrapping. Compare relative to the first line of content so that the host title and toolbars do not affect the measurement.

| Evidence | Scope |
| --- | --- |
| Obsidian 1.15.1 on macOS, dark theme | Reference screenshots show inline reveal, custom task states, list indentation, nested quotes, a colored highlight, a tag, a link, a heading inside a block comment, and a divider. |
| Chrome layout regression | Eight vertical positions relative to the first line must stay within 5 CSS pixels of the reference. The test also checks heading height on reveal, task visibility during label edits, theme switching, and exact Source text. |
| Chrome interaction tests | Keyboard pairing and deletion, bold and italic shortcuts, wrapped text, rectangular selections, undo, and callbacks. These checks verify pickaxe-md behavior independently of Obsidian. |

The [extended fixture](test/fixtures/Extended.md) uses [a local image](test/fixtures/sample.svg) and links to Compare. The following checks distinguish observations in the reference editor from automated tests of this package.

| Evidence | Scope |
| --- | --- |
| Obsidian 1.15.1 on macOS, manual | Compared Enter → Tab → Shift-Tab → Enter in a numbered list, moving into both highlights, wiki aliases and fragments, footnote layout, expanded and collapsed callouts, a title-only callout, a JavaScript fence, aligned cells with an escaped wiki alias, HTML and a missing image. |
| Obsidian 1.15.1 on macOS, second manual pass | Checked the color names, nested title toggles, selecting a callout or HTML block for editing, both fences during a body edit, rich HTML paste, image path selection, SVG zoom and Escape. Typed `[[co` → Tab → `#` → Enter and checked the heading and caret. |
| Obsidian, table keys | Clicked the formatted B, pressed Tab then Enter, moved left through A to the wiki alias, crossed the table boundary with arrows, and inserted a soft break. The saved note contained `<br>` and an escaped alias separator. |
| Obsidian 1.15.1 on macOS, [folding fixture](test/fixtures/Folding.md) | Compared nested headings, empty sections, trailing blank lines, disclosure controls, the ellipsis, Left → Right → Right, Enter, and the Fold all and Unfold all commands. Reopening a parent leaves child headings and list items collapsed after Fold all. |
| Chrome, layout and interaction regressions | Check five heading offsets against the folding fixture, nested list disclosures, caret restoration, edits at fold boundaries and exact Source. At 16 px the nested example measures 162 px closed and 218 px open. Check its insets, code block corners in both states, and positions of the table and HTML below. |
| Chrome, automated | Replayed the ordered list and table keys with cursor offsets. Tested folding and Source, task continuation, color changes, link completion, navigation, hover cancellation, footnotes, nested toggles, image sizing and zoom, fence reveal and copy, HTML sanitization, paste and drop, read-only mode, table editing and undo. |

Backspace at the end of a fold in Obsidian removed part of the hidden text during a manual test. In pickaxe-md the first Backspace or Delete toward a fold opens it without changing the source by default. Hosts can choose Obsidian’s deletion behavior with `createFolding({ revealBeforeDelete: false })`. The editor keeps existing table padding on focus and edits only the affected text. Obsidian realigned the entire sample table. The demo indexes its three drafts. Complex mixed list indentation and very large tables need more testing.

A paired Chrome run also compared the editor from a local Obsidian 1.15.1 installation and the library, with identical Markdown and macOS keyboard events. All 1,428 single-key samples matched the resulting text, anchor and head. Another 3,905 steps across 24 notes compared arrow keys with and without Shift and Option. In Source, a separate run covered 5,300 navigation steps across 30 notes and the same 1,428 single-key samples. The browser test checks the vertical position of each line in a 23-line Source fixture. A separate set of 129 paste scenarios checked HTML, lists, tasks and links. Another run covered 380 image key cases. In a separate comparison, 48 size resets and removals from the image menu matched the reference Markdown and selection in notes and cells. Chrome tests also check PNG clipboard bytes and delayed actions after a host menu takes focus. In a three-by-three table, 756 single-key checks and 68 sequences with Shift compared the active cell, its text, caret and selection rectangle. Table comparisons ignore the parent document’s padding. Pointer comparisons covered click placement, double-click, triple-click and Shift-click around formatted spans. These runs compared text and selection offsets, without measuring pixels. Run `npm run test:parity` on macOS to replay 26,927 steps from [the navigation fixtures](test/fixtures/Navigation.json), 3,124 steps from [the wrapped fixtures](test/fixtures/Wrapped.json) and eight focused checks at soft wraps in Chrome. This includes Ctrl-arrow syntax jumps and Shift-selection across reference definitions, comments and formatted headings. This checks the Markdown and both selection endpoints after every keypress without requiring Obsidian. The other browser tests keep representative cases, including Shift-Enter, deleting list markers, Option-arrow navigation and extending a selection through a collapsed callout. The reference renderer used in-memory test notes and a stub application host. The package and tests contain no Obsidian assets or code.

The navigation traces include 11,771 steps on 24 samples mixing Arabic, Hebrew, Latin and CJK text. The paired run checked 1,188 steps during composition, confirmation, selection, undo and redo in Live Preview and Source. In a separate case, converting `【【` during an uncommitted composition duplicated text in the reference editor. Conversion here waits for confirmation. Tests cover composing over numbered list items and in an active table cell.

A mixed-direction pass checked 1,152 document commands and 640 table keys with matching text, caret and selection. At 320 px the two editors agreed on 2,032 of 2,040 single keys. After horizontal scrolling, End and its variants could land on opposite sides of one space in a wrapped Hebrew heading. A fresh note produced the same position in both editors.

The wrapped fixtures cover 40 samples with a 320 px writing area in Live Preview and Source. They include lists, continuations, indented code, quotes, inline styles, headings and links. Eight additional Home, End and arrow tests cover line breaks next to hidden delimiters. A separate paired run checked 2,400 individual keys per mode at five offsets in the same paragraphs. Another 3,600 checks moved the same inline spans around a soft wrap.

With `formatting: "obsidian"`, 282 commands across nine active and inactive cells and 188 commands on row and column grips matched the full Markdown, parent offsets, cell focus and selection. Another 114 forward and reversed drags followed by Delete, Backspace or cut matched, along with 756 single-key checks in a multiline grid. After rectangular formatting, 176 steps matched the source, all ranges, the active cell and subsequent navigation or undo. Another 216 clicks, drags and follow-up keys compared grip focus and selection. Six deletions of the final row differed only in document offsets after the grid. Separately, 95 combinations of clear, delete, cut and keyboard removal checked row and column boundaries. A further 48 formatting actions checked a rectangular selection and its active text range. Parent offsets following a table can differ because of source padding. At equal table widths 76 key sequences matched in a cell with a Markdown image, including path and label editing, arrow movement across a wrapped URL, and selection extension.

A formatting pass compared 8,520 calls to bold, italic, code, strikethrough, comments, highlight, a specific highlight color and clear formatting. There were 23 differences, mainly on code spans with multiple backticks. A separate set compared 2,680 keystrokes with two or three cursors. In 9 cases the editors differed when formatting the same word or span twice or replacing two multi-line selections with brackets. The library keeps one pair of markers around a shared word and preserves both cursors when removing a style. Of 59 typing and undo/redo sequences (573 steps), 57 matched in full. The two exceptions were the same shared-word and shared-span cases. Separately, all 109 line deletion cases matched.

On 271 table recognition samples, 253 rendered the same rows and cell text. Cases that differ include uneven rows, a Setext underline following the last row, incomplete outer pipes and trailing whitespace. A short separator can hide extra values in the reference editor. This editor shows all source values. With default formatting, missing cells remain virtual until edited.

On a table with matching source padding, 170 source positions and selections matched the active editor, focus and both endpoints. A further 340 actions at the table boundaries and in adjacent prose matched text and selection except for four padding differences on Enter and Delete inside cells. Backspace just below the table selects the block before deleting it. An arrow past the final row at the end of the document adds an undoable newline.

Additional cell navigation checks covered 144 page and document jumps, including selection extension, and 150 modifier-key combinations in single- and multi-line cells. These matched cell text, selection and focus. A broader run of 630 checks, including Ctrl-Left and Ctrl-Right at a wiki alias, differed once when wrapping a selected wiki link with a Markdown link. The library keeps the escaped pipe inside the cell.

In 98 rendered cell samples, visible text matched in 96. Two exceptions were a note embed and a raw HTML image. The library leaves raw image markup visible and loads only host-resolved Markdown images. All 76 samples of active cell text matched. Of 225 single, double and triple clicks, 220 matched the cell, text and caret or selection. Remaining differences occurred at highlight and link boundaries. The browser suite tests the first click before marker reveal and targets after hidden line breaks.

A comparison of menu checks covered 11,410 ranges in 115 samples. The formatting flags matched for 11,267 ranges. The remaining cases involved four adjacent asterisks between bold spans or spaces inside adjacent highlights. Another 24 checks compared the items marked in open submenus.

For the text menu, 20 pointer actions on a reverse selection matched in both editors. A separate set of 2,022 command calls compared Markdown, anchor and head across links, paragraphs, callouts, tables, code blocks, horizontal rules and footnotes. There were 12 differences. Eleven were numbers inside new fenced blocks, which this library intentionally preserves. One involved the parent counter after wrapping an indented list item in a callout. Footnote checks used a simulated index of numeric definitions. A paired pointer run compared 308 cases around inline syntax, including delayed selection of HTML source.

A further comparison covered 392 pointer drags across rendered and editable spans, callouts, tables and code. Of these, 379 matched the selection, focus and document length directly. In 12 cases Obsidian padded the table when entering a cell. The selected cell text matched, but the parent Markdown offsets changed. This editor preserves the original padding. For one reverse drag across a short inline HTML element, repeated reference runs gave different bounds. This editor keeps the entire HTML fragment selected in either direction when dragging between its edges.

In 26 callout menu cases, the resulting Markdown and selection matched 24 times. The other two cases preserve the optional metadata after the type (for example, `[!info|blue]`) when choosing a different type. The reference discarded it.

Formatting checks used 63,676 commands on synthetic text, including partial delimiters, nested styles and fenced code. Markdown and both selection endpoints matched in 62,826 cases. All 12,386 highlight commands matched, including splits at spaces and changes between colors. Remaining differences include ambiguous adjacent comments, overlapping emphasis and unfinished multiline code. The library keeps selections inside the document and avoids deleting delimiters in a neighboring comment.

Suggestion tests supplied the same ordered options from a synthetic index. All 99 tag steps and 361 of 362 wiki and Markdown link steps matched, including the active item, document and caret or selection. The reference threw an exception on an unresolved nested heading in Markdown mode. The library keeps the entered path. The default theme was compared on a five-item list with filenames, folders and aliases.

Hover checks used the installed page preview handler with a synthetic card. In 45 checks, visibility matched for wiki links, relative Markdown links, table cells, footnote references and Source links. These compare appearance and dismissal timing, including moving the pointer into a card. The host supplies the contents of linked notes.

For rectangular selections and modifier clicks, 396 gestures matched every selection range, main index and the result of Escape. Left-button drags hold the pre-drag layout. A middle-button drag reveals markup as the pointer moves.

For headings, all 10,037 key steps matched across the six levels, including titles with bold, code, tags and trailing hashes. An additional 7,306 steps matched on titles with unusual spacing and mixed inline markup.

For folding, the paired run checked 126 note layouts, including ordinary indentation, code, Setext headings and list continuations. It also checked 440 command steps and 1,200 key events with Obsidian-style deletion enabled. Three cases differed when typing over the line break just after a fold. In the reference, the caret sometimes skipped the next character, so typing `ab` before `# Next` produced `a#b Next`. This library keeps the typed characters together. The layout comparison excludes frontmatter.

Exact font rendering varies across platforms. Some overlapping or repeated Markdown delimiters still have different interpretations in Lezer and Obsidian. Wrapped layouts and keyboard edge cases need testing across operating systems. The host chooses how to handle links and tags. Done tracks the behavior in the table. It does not imply a pixel-for-pixel match or identical behavior on every keyboard layout.

For new features, test incomplete input, keyboard access, IME composition, large documents, and behavior when an optional provider is unavailable. Check the packed ESM files and type declarations in a clean consumer.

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
