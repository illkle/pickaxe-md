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
| 1 | [Inline code][syntax] | ✅ Done | Hide matching backtick runs and keep the contents literal. |
| 1 | [Headings][syntax] | ✅ Done | Apply H1–H6 sizing from the first `#`. Keep empty markers visible and hide opening and closing hashes on inactive headings with text. |
| 1 | [Escaped punctuation][syntax] | ✅ Done | Hide the escape backslash in preview and show it when the cursor touches the escape. |
| 1 | [Strikethrough][syntax] | ✅ Done | Render text between paired `~~` markers with a line through it. |
| 1 | [Horizontal rules][syntax] | ✅ Done | Replace parsed thematic breaks with dividers. List markers and Setext underlines stay distinct. |
| 1 | [Editor display options][settings] | ✅ Done | Configure line numbers, readable width in characters, tab width, direction, and spellcheck. |
| 1 | [Source mode][modes] | ✅ Done | Toggle all preview rules while retaining the document and selection. |
| 2 | [Live Preview reveal][modes] | ✅ Done | Reveal markers for the selected inline spans while keeping adjacent formatting and task labels in preview. |
| 2 | [Multiple cursors][cursors] | ✅ Done | Alt/Option-click to add cursors, Shift-Alt-drag for a rectangle, and Escape to simplify the selection. |
| 2 | [Bulleted, numbered, and nested lists][syntax] | ✅ Done | Preview bullets and explicit numbers, keeping the original nesting. Editing commands are tracked separately. |
| 2 | [Task list checkboxes][syntax] | ✅ Done | Toggle one Unicode status character. Space is unchecked. Non-space symbols are checked. Only `x` and `X` cross out the label. Undo restores the original marker. |
| 2 | [Highlights][syntax] | ✅ Done | Render `==text==` with a default color or a red, orange, yellow, green, blue, or purple circle prefix. |
| 2 | [Inline and block comments][syntax] | ✅ Done | Keep `%%` comments visible and editable across blank lines. Render nested Markdown within the dimmed comment and keep the delimiters visible. |
| 2 | [Blockquotes][syntax] | ✅ Done | Keep quote bars aligned across wrapped text, nesting, and continuation lines. Retain the bars when revealing markers on the active line. |
| 2 | [Tags][tags] | ✅ Done | Recognize Unicode and nested tags, exclude numeric-only tags, and pass Ctrl/Cmd-clicks to the host. |
| 2 | [External links][syntax] | ✅ Done | Style labels, bare URLs, and email addresses. Reveal destinations for editing and delegate Ctrl/Cmd-clicks to the host. |
| 2 | [Automatic pairing][settings] | ✅ Done | Pair brackets, quotes, and Markdown delimiters when typing or wrapping a selection. |
| 2 | [Indentation guides][settings] | ✅ Done | Draw a vertical guide for each parent list level across wrapped lines. |
| 2 | [Basic editing shortcuts][shortcuts] | ✅ Done | Use CodeMirror history, navigation and editing keymaps, bold and italic toggles, and native clipboard handling. Hosts can opt out. |
| 3 | [Smart lists][settings] | 🟡 Partial | The preset includes CodeMirror’s Markdown keymap. Check continuation, indentation, exiting lists, and numbering against Obsidian. |
| 3 | [Heading and list folding][folding] | 🔵 Planned | Toggle individual sections and fold or unfold all sections. |
| 3 | [Code blocks][syntax] | 🟡 Partial | Preview skips code contents. Add block styling and language-aware highlighting with optional language support. |
| 3 | [Highlight color picker][syntax] | 🔵 Planned | Show a swatch on cursor entry and update just the chosen color marker. |
| 3 | [Internal links and display text][links] | 🔵 Planned | Support Wikilinks and Markdown paths, custom labels, and host-controlled navigation. |
| 3 | [Heading and block references][links] | 🔵 Planned | Handle nested headings, `^id` definitions, and targets like `[[Note#^id]]`. |
| 3 | [Footnotes][syntax] | 🔵 Planned | Connect named and numbered references to multiline definitions and support inline notes. |
| 3 | [Callout formatting][callouts] | 🔵 Planned | Render types, icons, custom titles, and title-only callouts. Support inserting a callout around a selection. |
| 3 | [Images][embeds] | 🔵 Planned | Support Markdown and embedded images with width and height hints. Handle missing resources and delayed loads. |
| 3 | [Properties display][properties] | ⚪ Not planned | Distinguish frontmatter from ordinary Markdown and support visible, hidden, and raw YAML modes. |
| 4 | [Nested and foldable callouts][callouts] | 🔵 Planned | Preserve nested Markdown and independent fold states, including the initial open or closed marker. |
| 4 | [Internal link suggestions][links] | 🔵 Planned | Suggest files, headings, and blocks from the host index and insert the chosen link in the configured format. |
| 4 | [Linked file previews][links] | 🔵 Planned | Request preview content from the host on hover and cancel stale requests. |
| 4 | [HTML paste and drop][settings] | 🔵 Planned | Convert rich clipboard or dropped content to Markdown and allow plain paste. |
| 4 | [HTML in notes][html] | 🔵 Planned | Respect HTML block boundaries and render only sanitized content under the host’s policy. |
| 4 | [Math][advanced] | ⚪ Not planned | Render inline and display math through an optional renderer. Reveal source and handle incomplete expressions. |
| 4 | [Mermaid diagrams][advanced] | ⚪ Not planned | Render fenced diagrams with an optional renderer, including internal links and invalid input handling. |
| 4 | [Audio and PDF embeds][embeds] | ⚪ Not planned | Support playback and PDF page and height parameters through host-provided resources. |
| 4 | [Table display][advanced] | 🔵 Planned | Parse alignment, empty cells, inline formatting, and escaped pipes in links or embeds. Keep source accessible. |
| 5 | [Embedded notes and fragments][embeds] | ⚪ Not planned | Show live content from another note, heading, list, or block. Refresh on changes and guard against recursive embeds. |
| 5 | [Typed property editing][properties] | ⚪ Not planned | Edit text, lists, numbers, checkboxes, dates, date-times, and tags with keyboard navigation and localized YAML edits. |
| 5 | [Visual table editing][advanced] | 🔵 Planned | Insert tables, edit cells, change alignment, add, remove, move, and sort rows or columns. Preserve selection and undo across structural edits. |

## Integration boundaries

- **Document.** CodeMirror owns the text. Rendering and mode changes never rewrite it. Explicit edits must preserve unrelated text, including unknown syntax.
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

Exact font rendering varies across platforms. The light palette, keyboard edge cases, and wrapped layouts still need direct comparison with Obsidian. The host chooses how to handle links and tags. The interactive highlight color picker remains under Effort 3.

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
