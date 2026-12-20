# pickaxe-md · Obsidian editor parity

The target is the experience of writing Markdown in Obsidian’s [Live Preview and Source modes][modes]. The table covers the editing surface, including interactions that need data from the host application. Each feature links to the relevant Obsidian Help page. The [Obsidian Flavored Markdown overview][ofm] provides a cross-check for syntax coverage.

**Effort** estimates the complexity of implementing the full behavior in CodeMirror 6, from 1 (local styling) to 5 (interactive documents inside the editor). The ordering leaves release priorities open.

- ✅ **Done** — The feature works as described.
- 🟡 **Partial** — Some behavior is implemented. The last column explains what remains.
- ⚪ **Not planned** — No implementation is currently scheduled in pickaxe-md.

| Effort | Obsidian editor capability | Status | What works or remains |
| --- | --- | --- | --- |
| 1 | [Bold and italic][syntax] | ✅ Done | Both asterisk and underscore forms, including nested emphasis. |
| 1 | [Inline code][syntax] | ✅ Done | Hide matching backtick runs and keep the contents literal. |
| 1 | [Headings][syntax] | ✅ Done | Render six ATX levels and hide optional closing hashes. |
| 1 | [Escaped punctuation][syntax] | 🟡 Partial | Lezer prevents escaped markers from triggering formatting. The backslash stays visible. |
| 1 | [Strikethrough][syntax] | ⚪ Not planned | Recognize paired `~~` markers and style their contents. |
| 1 | [Horizontal rules][syntax] | ⚪ Not planned | Draw a divider for recognized breaks without confusing them with list items. |
| 1 | [Editor display options][settings] | ⚪ Not planned | The host configures line numbers, readable width, tab width, text direction, and spellcheck. |
| 1 | [Source mode][modes] | ✅ Done | Toggle all preview rules while retaining the document and selection. |
| 2 | [Live Preview reveal][modes] | 🟡 Partial | Currently reveals whole selected lines. Narrow the reveal to the formatted span under the cursor where appropriate. |
| 2 | [Multiple cursors][cursors] | 🟡 Partial | Every selection participates in reveal. The host enables multiple selections and binds the gestures. |
| 2 | [Bulleted, numbered, and nested lists][syntax] | ✅ Done | Preview bullets and explicit numbers, keeping the original nesting. Editing commands are tracked separately. |
| 2 | [Task list checkboxes][syntax] | 🟡 Partial | Toggle space, `x`, or `X` with undo support. Other completion marks such as `[?]` and `[-]` still need parser support. |
| 2 | [Highlights][syntax] | ⚪ Not planned | Recognize `==text==` including the optional color emoji. |
| 2 | [Inline and block comments][syntax] | ⚪ Not planned | Distinguish `%%` comments in the editor and keep their text editable across lines. |
| 2 | [Blockquotes][syntax] | ⚪ Not planned | Style quoted lines, nested quotes, and continuation lines. |
| 2 | [Tags][tags] | ⚪ Not planned | Recognize valid tags and nested paths such as `#research/books`. Delegate search to the host. |
| 2 | [External links][syntax] | ⚪ Not planned | Preview the link label, reveal the destination for editing, and pass activation to the host. |
| 2 | [Automatic pairing][settings] | ⚪ Not planned | Pair brackets, quotes, and Markdown delimiters around a cursor or selection. |
| 2 | [Indentation guides][settings] | ⚪ Not planned | Show the relationship between parent and child items across wrapped lines. |
| 2 | [Basic editing shortcuts][shortcuts] | ⚪ Not planned | The host configures history, clipboard, navigation, and selection commands through the editor keymap. |
| 3 | [Smart lists][settings] | 🟡 Partial | The preset includes CodeMirror’s Markdown keymap. Check continuation, indentation, exiting lists, and numbering against Obsidian. |
| 3 | [Heading and list folding][folding] | ⚪ Not planned | Toggle individual sections and fold or unfold all sections. |
| 3 | [Code blocks][syntax] | 🟡 Partial | Preview skips code contents. Add block styling and language-aware highlighting with optional language support. |
| 3 | [Highlight color picker][syntax] | ⚪ Not planned | Show a swatch on cursor entry and update just the chosen color marker. |
| 3 | [Internal links and display text][links] | ⚪ Not planned | Support Wikilinks and Markdown paths, custom labels, and host-controlled navigation. |
| 3 | [Heading and block references][links] | ⚪ Not planned | Handle nested headings, `^id` definitions, and targets like `[[Note#^id]]`. |
| 3 | [Footnotes][syntax] | ⚪ Not planned | Connect named and numbered references to multiline definitions and support inline notes. |
| 3 | [Callout formatting][callouts] | ⚪ Not planned | Render types, icons, custom titles, and title-only callouts. Support inserting a callout around a selection. |
| 3 | [Images][embeds] | ⚪ Not planned | Support Markdown and embedded images with width and height hints. Handle missing resources and delayed loads. |
| 3 | [Properties display][properties] | ⚪ Not planned | Distinguish frontmatter from ordinary Markdown and support visible, hidden, and raw YAML modes. |
| 4 | [Nested and foldable callouts][callouts] | ⚪ Not planned | Preserve nested Markdown and independent fold states, including the initial open or closed marker. |
| 4 | [Internal link suggestions][links] | ⚪ Not planned | Suggest files, headings, and blocks from the host index and insert the chosen link in the configured format. |
| 4 | [Linked file previews][links] | ⚪ Not planned | Request preview content from the host on hover and cancel stale requests. |
| 4 | [HTML paste and drop][settings] | ⚪ Not planned | Convert rich clipboard or dropped content to Markdown and allow plain paste. |
| 4 | [HTML in notes][html] | ⚪ Not planned | Respect HTML block boundaries and render only sanitized content under the host’s policy. |
| 4 | [Math][advanced] | ⚪ Not planned | Render inline and display math through an optional renderer. Reveal source and handle incomplete expressions. |
| 4 | [Mermaid diagrams][advanced] | ⚪ Not planned | Render fenced diagrams with an optional renderer, including internal links and invalid input handling. |
| 4 | [Audio and PDF embeds][embeds] | ⚪ Not planned | Support playback and PDF page and height parameters through host-provided resources. |
| 4 | [Table display][advanced] | ⚪ Not planned | Parse alignment, empty cells, inline formatting, and escaped pipes in links or embeds. Keep source accessible. |
| 5 | [Embedded notes and fragments][embeds] | ⚪ Not planned | Show live content from another note, heading, list, or block. Refresh on changes and guard against recursive embeds. |
| 5 | [Typed property editing][properties] | ⚪ Not planned | Edit text, lists, numbers, checkboxes, dates, date-times, and tags with keyboard navigation and localized YAML edits. |
| 5 | [Visual table editing][advanced] | ⚪ Not planned | Insert tables, edit cells, change alignment, add, remove, move, and sort rows or columns. Preserve selection and undo across structural edits. |

## Integration boundaries

- **Document.** CodeMirror owns the text. Rendering and mode changes never rewrite it. Explicit edits must preserve unrelated text, including unknown syntax.
- **Package.** The root engine stays independent of all features. `pickaxe-md/core` collects everyday formatting and the Markdown parser. Tables, math, diagrams, and other heavy features belong in separate imports.
- **Application.** The host owns storage, encoding, file titles, link resolution, indexes, permissions, and network access. The library stays independent of UI frameworks and vault layouts.
- **Scope.** Standalone Reading view, workspace panes, graph, sync, and plugin compatibility sit outside this editor inventory.

## Verification

The current suite checks document preservation, selection reveal, task edits and undo, parser integration, and module isolation. For new features, test incomplete input, keyboard access, IME composition, large documents, and behavior when an optional provider is unavailable. Check the packed ESM files and type declarations in a clean consumer.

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
