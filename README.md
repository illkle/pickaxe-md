# pickaxe-md

A Markdown editor toolkit for CodeMirror 6. Our goal is feature and interaction parity with [Obsidian’s Markdown editor](https://obsidian.md/help/edit-and-read). We want typing, selecting text, and switching between Live Preview and Source to feel as close to Obsidian as possible.

The `core()` preset includes inline formatting, headings, lists, tasks, blockquotes, dividers, comments, tags, and external links. Move a cursor into a formatted span to edit its markers. Touching formatted spans reveal together. Spaces, plain text and HTML separate them. Source shows the whole document as written. See the [parity table](https://github.com/illkle/pickaxe-md/blob/main/ROADMAP.md) for the scope of each feature and the [verification notes](https://github.com/illkle/pickaxe-md/blob/main/test/PARITY.md) for the interaction tests and known differences.

## Try the editor

Run `npm ci` and `npm run demo` in the checkout, then open [the local demo](http://127.0.0.1:5303/). Set `PORT` to change the loopback port. Use the note selector or open the [extended example](http://127.0.0.1:5303/#extended) to try the optional modules. Open the [folding example](http://127.0.0.1:5303/#folding) to try nested headings, lists and the fold-all controls. Each sample has an independent draft. Edits stay in the current browser’s local storage. Switch between Live Preview and Source to compare the rendered note with its Markdown.

## Install from GitHub Releases

Open [Releases](https://github.com/illkle/pickaxe-md/releases) and copy the link to the attached `pickaxe-md-<version>.tgz` asset. The automatic source archives lack the compiled files. Replace `<asset-url>` below with the full link and commit your application's lockfile to pin the build.

```sh
npm install "<asset-url>" \
  @codemirror/state@6 @codemirror/view@^6.43.0 @codemirror/language@6 \
  @codemirror/commands@6 @codemirror/autocomplete@6 \
  @codemirror/lang-markdown@6 @lezer/common@1 @lezer/markdown@1
```

The package ships as ESM with TypeScript declarations. Keep one copy of each CodeMirror package in your app. Nested callouts use ranked block wrappers from `@codemirror/view` 6.43 or later. Install all the peers above for `pickaxe-md/core`. The root engine only requires state, view, language, and Lezer common. The editor helpers use commands and autocomplete. The syntax extension uses Lezer Markdown.

## Cut a release

Every push to `main` creates a GitHub prerelease with version `<package.json version>-canary.<run ID>.<attempt>`. A rerun of the full workflow gets a new version. Canaries never replace the latest stable release.

For a stable release, open [Actions → Release](https://github.com/illkle/pickaxe-md/actions/workflows/release.yml), select **Run workflow** on `main`, and enter an unused version such as `0.1.0` without a `v` prefix. The workflow tags the tested commit as `v<version>` and attaches `pickaxe-md-<version>.tgz`. It sets the package version only on the runner. Update the base version in the repository separately when starting a new development cycle.

Pull requests and releases run the build, Node tests, [performance checks](https://github.com/illkle/pickaxe-md/blob/main/test/PERFORMANCE.md), and Chrome tests on macOS. CI installs the packed archive in a clean project to check the version, ESM imports and TypeScript declarations. Releases require both jobs to pass. The package stays marked `private` to prevent publishing to the npm registry.

## Build a local archive

In the library checkout, use Node.js 26 and npm to build and test the package.

```sh
npm ci
npm test
npm run test:browser  # requires a local installation of Google Chrome
npm run test:parity   # replay the macOS navigation fixtures in Chrome
npm run test:memory   # check collection of destroyed editors in Chrome
npm run test:size     # check the gzip budget of each measured entry
npm run bench         # measure navigation, block updates and table edits
npm pack
node scripts/check-package.mjs
```

Use the local archive path in place of `<asset-url>` in the install command above.

For an optional live comparison on macOS, see [testing against a local Obsidian installation](https://github.com/illkle/pickaxe-md/blob/main/test/PARITY.md#local-renderer).

## Start with one preset

Add `<button id="mode">Source</button><div id="editor"></div>` to the page and load this TypeScript module through your bundler.

```ts
import { EditorView } from "@codemirror/view"
import { core, previewMode, setPreviewMode } from "pickaxe-md/core"

const view = new EditorView({
  parent: document.querySelector<HTMLElement>("#editor")!,
  doc: "Today\n\n# Release\n\n- Review **changes**\n- [ ] Run `npm test`",
  extensions: [core()],
})

const button = document.querySelector<HTMLButtonElement>("#mode")!
button.onclick = () => {
  const next = previewMode(view.state) === "live" ? "source" : "live"
  view.dispatch({ effects: setPreviewMode.of(next) })
  button.textContent = next === "live" ? "Source" : "Live Preview"
}

export function readMarkdown() {
  return view.state.sliceDoc()
}

export function dispose() {
  button.onclick = null
  view.destroy()
}
```

Call `dispose()` when removing the editor. Use `core({ mode: "source" })` to start in Source mode. Switching modes preserves selection and folds and adds no undo step. Source displays the syntax itself with heading sizes, emphasis, links, highlights, comments, lists and the installed code or table styles. The preset includes history and key bindings. Ctrl/Cmd+B and Ctrl/Cmd+I toggle bold and italic on the current word or selection. At the end of a formatted span, repeat the shortcut to continue writing outside it. Multi-line selections preserve heading and list markers. Ctrl/Cmd+K inserts a Markdown link. Ctrl/Cmd+/ toggles a comment on the word or selection. Ctrl/Cmd+L creates a task or toggles its status. Ctrl/Cmd+D deletes the selected lines. Word navigation, selection and deletion use the same boundaries in text, HTML and fenced code. Browser and system shortcuts may intercept these commands before they reach the editor. Backspace between matching delimiters removes one character on each side. Typing a generated closer moves the caret past it without replacing the character.

## Configure editing

Pass these options directly to `core()`. Except for `appearance`, the display and input settings also work with the standalone `editorOptions()` extension.

| Option | Default | Behavior |
| --- | --- | --- |
| `appearance` (preset only) | `"auto"` | Follow the system color scheme or select `"light"` or `"dark"`. Pass `false` to keep host typography, palette, and default width. |
| `readableLineLength` | `80` in the styled preset | Limit the writing area in `ch`. Use `0` for full width. The standalone editor helpers leave the width unchanged by default. |
| `lineNumbers` | Off | Show the line number gutter. |
| `direction` | `"auto"` | Use the first strong character on each line or in each cell. Neutral lines inherit the previous visible line’s direction. Fenced code stays left to right. Set `"ltr"` or `"rtl"` for a fixed direction. |
| `spellcheck`, `tabSize` | CodeMirror defaults | Set browser spellcheck and tab width in columns. |
| `indentationGuides` | On | Draw vertical guides at parent list markers, including wrapped lines. |
| `multipleCursors` | On | Alt/Option-click to add a cursor, Shift-Alt-drag for a rectangle, Escape to simplify the selection. The browser paints the primary range and a CodeMirror layer paints additional ranges. Omit a separate `drawSelection()` extension to keep native highlighting. |
| `autoPair` | On | Pair brackets, quotes, and Markdown delimiters. Typing a delimiter around a selection keeps the text selected. |
| `shortcuts` | On | Install history, editing and navigation keys, and Markdown list keys. Ctrl+Left/Right on macOS and Alt+Left/Right on other platforms move by syntax, with Shift to extend a selection. Disable when the host supplies them. The preset also handles Markdown links and list prefixes on paste. |

Enter continues a list or quote. Shift-Enter adds a continuation aligned with the label. Tab at a caret moves the entire item. With a selection, Tab leaves unselected child items at their original depth. Shift-Tab moves descendants along with the parent. Numbered siblings update in the same undo step. Consecutive edits to adjacent text can share a history event. Home moves to the start of a list label and then to the line start. On macOS, Option-Up and Option-Down move to line boundaries. Hold Shift to extend a selection.

Paste a URL over a single-line selection to turn it into a link. With multiple selections, paste one URL for all labels or one URL per line. Pasting items at the start of a list label reuses the existing bullet and keeps task states. Plain paste bypasses these transformations.

Use `core({ onOpenLink, onTagClick })` for host actions. A click on a rendered HTTP(S) or mailto link, bare web address or email calls `onOpenLink(url, view, event)`. Clicking a tag calls `onTagClick(tag, view, event)` with its original spelling, excluding the hash. Middle-click and Ctrl/Cmd-click also work on revealed markup and in Source. Use the `MouseEvent` to decide where to open a target. The host validates destinations and decides whether to open or search. The core preset never initiates a request.

Shift-click extends the selection. Plain clicks inside revealed links place the caret. During a text drag, markers stay in their original positions until just after release. With `onOpenLink` installed, drag a rendered link to copy its URL. The original link and any previous selection remain in the document. Double-clicking an entire formatted word selects its paired delimiters too. Triple-click selects a line without its final newline.

## Add optional modules

Pass preview rules to `core({ features })`. It installs their Lezer syntax extensions alongside the preset. Put standalone CodeMirror extensions such as `folding` and `callouts` next to `core()`. The preset imports none of the modules below.

```ts
import { core } from "pickaxe-md/core"
import { callouts } from "pickaxe-md/callouts"
import { richCopy } from "pickaxe-md/clipboard"
import { folding } from "pickaxe-md/folding"
import { footnotes } from "pickaxe-md/footnotes"
import { highlightPicker } from "pickaxe-md/picker"
import { internalLinks } from "pickaxe-md/internal"
import { images } from "pickaxe-md/images"
import { tables } from "pickaxe-md/tables"

const assets = new Map<string, string>() // Populate with approved object URLs.
const notes = new Map([["Guide", "Getting started"], ["Plan", "Next steps"]])
const links = internalLinks({
  format: "wiki",
  suggest(query) {
    return [...notes.keys()].filter(path => path.includes(query)).map(target => ({ target }))
  },
  suggestTags: query => ["draft", "work/notes"].filter(tag => tag.includes(query)),
  preview: ({ path }) => notes.get(path),
  dropText({ path, headings, block }) {
    if (!notes.has(path)) return
    const target = [path, ...headings, ...(block ? ["^" + block] : [])].join("#")
    return "[[" + target + "]]"
  },
  open: ({ path, headings, block }) => console.log(path, headings, block),
})

export const extensions = [
  core({ features: [tables, footnotes, highlightPicker, links, images(path => assets.get(path))] }),
  callouts, folding, richCopy(),
]
```

| Module | Usage |
| --- | --- |
| `folding` | Hover over a heading or a line with indented children to reveal its arrow. Click the arrow to collapse, or click the ellipsis to reopen. Call `toggleFold(view)` for the current line, `foldMore(view)` or `foldLess(view)` to step through enclosing levels, and `foldAll(view)` or `unfoldAll(view)` for the whole note. Folds stay in place across mode changes. |
| `code` | Add `codeBlocks` to `features` and install `@lezer/highlight@1`. Supply `codeLanguages` as a language lookup or a CodeMirror language description array. Click the language label to copy the code. Moving into the body reveals both fences. Without a matching language the block retains monospace styling. |
| `picker` | Add `highlightPicker`. Click the swatch in an active colored highlight. Default removes the color prefix. To add a color, use **Format → Highlight** with the optional context menu. Plain `==` markers stay editable. |
| `internal` | Add `internalLinks(options)`. Type `[[` for [suggestions](#link-and-tag-suggestions). Click the rendered label to open the target, or use middle-click or Ctrl/Cmd-click from the source. For a local fragment the editor looks up the heading or block in the current document. With `open` or `dropText` installed, drag a label to copy its target. The optional `dropText(ref, view)` callback can generate Markdown from a host index. Returning `undefined` inserts the plain path and fragment. |
| `context-menu` | Install `editorMenu(options)` alongside the preset to add the document context menu. Call `runEditorCommand(view, name)` to trigger a command from a toolbar or shortcut. |
| `footnotes` | Add `footnotes` for `[^name]`, `[^1]`, indented continuation lines and `^[inline text]`. Ctrl/Cmd-click jumps between a reference and its definition. Use `insertFootnote(view)` to add a numbered reference and append a definition. |
| `callouts` | Install `callouts` and run `insertCallout(view)` to wrap selected lines. Click titles to toggle nested `[!tip]+` and `[!warning]-` blocks independently. Click the body or the edit button to select the entire outer callout. The initial sign stays in the source. See [rendered callouts](#rendered-callouts) for native selection, links, notes and optional modules. |
| `images` | Add `images(resolve)` for Markdown images and wiki image embeds. Use `![Alt\|200x100](path.png)` or `![[path.png\|200]]`. The host validates the path and returns a URL or `undefined`. Click once or move onto the image with an arrow to select it. Press Enter to edit the path, Tab for the label or Escape to finish. Use `+`, `-`, `0` or drag the corner to resize. Space opens the gallery. |
| `clipboard` | Add `richCopy()` for Markdown and HTML alongside plain text on native copy and cut. It also works in active table cells and in Source. It uses the editor’s clipboard output filters. |
| `html` | Install `dompurify@3` and `turndown@7`. Add `richPaste()` for HTML paste and drop. Use Ctrl/Cmd+Shift+V to paste plain text. Add `htmlBlocks(allow)` for approved HTML blocks and paired inline elements, including `<kbd>`, `<em>` and `<mark>`. The renderer strips scripts, event handlers and external resources. It keeps the initial state of `<details open>` and delegates HTTP(S), email and relative links in HTML widgets to the installed host callbacks. Click the summary to expand or collapse it. Click the block body or its edit button to select the HTML source. Move the caret into an inline element to reveal it. |
| `tables` | Add `tables` to `features` and run `insertTable(view)` to insert a grid. Click to place the caret. Tab and Shift-Tab select adjacent cells, Enter selects the cell below, and Shift-Enter inserts a break stored as `<br>`. Arrow keys cross cell boundaries. Escape keeps focus in the cell. Select a cell and use the table menu to change alignment, add, move, remove or sort rows and columns. Choose Edit Markdown to reveal the source. |

For a round trip, use `text/plain` or `text/markdown`. Both contain the original selection after any host output filters. `richCopy()` builds `text/html` separately for pasting into rich text editors. It includes headings, paragraphs, formatting, lists, callouts, code, safe links, notes and tables. It copies image labels without loading resources. Raw HTML is escaped unless the host enables and approves it with `htmlBlocks(allow)`. Native copy with an empty selection copies the line. The context menu’s text commands operate on selected text only. Pasting back into the editor recognizes Markdown copied from pickaxe-md or Obsidian, even when the browser drops the Markdown MIME type.

### Folding

Folding preserves the original selection, even when both ends are hidden. Left and Right cross the ellipsis in one step. Heading sections include blank lines before the next heading. Indented sections end at the last nonblank child line and can include lists, footnotes, ordinary text or code.

Use `createFolding({ headings: false })` or `createFolding({ indentation: false })` in place of `folding` to disable either kind. By default, Backspace and Delete toward hidden text open the fold first. An explicit selection containing the whole fold can still replace it. To allow deletion in one keystroke as in Obsidian, pass `createFolding({ revealBeforeDelete: false })`. **This can remove hidden Markdown.**

### Rendered callouts

Drag inside a callout to select the displayed text, including paragraphs and footnotes. Copy uses that native selection. A selection that starts in the surrounding Markdown treats the entire callout as one block. Click the body or use **Edit callout** to select its Markdown. A task checkbox changes only its status character.

The body uses the Markdown extensions installed in the parent editor. Optional modules provide code with a copy button, read-only pipe tables, host-resolved images and approved HTML. Links and tags use the same host callbacks as ordinary paragraphs. With `footnotes`, references in the title and body share a local sequence. Definitions and inline notes appear below the callout and stay visible when the title collapses. Select a reference to jump to its note, or the return arrow to go back.

With `htmlBlocks(allow)`, the host can approve HTML inside a callout. A line taken up entirely by a continuation of an HTML element ends the callout. Its opening line stays inside. Folding the callout or selecting its source leaves the remaining lines alone. Within the rendered body, an HTML block keeps the following text literal until the next paragraph break. Inline elements can contain Markdown.

With `editorMenu()`, right-click a rendered callout to edit the outer block or change its type. **Other...** searches built-in names and accepts custom types. **None** removes the title line and one level of quoting in a single undoable edit.

### Host callbacks and code languages

The image resolver and the `suggest` and `preview` callbacks accept an `AbortSignal` as their second argument. Return a value or a promise. Hover previews accept plain text or a trusted host element. The host owns the index, navigation, asset lifetime and network policy. For code highlighting with JavaScript, install `@codemirror/lang-javascript` and use the following configuration.

```ts
import { javascriptLanguage } from "@codemirror/lang-javascript"
import { core } from "pickaxe-md/core"
import { codeBlocks } from "pickaxe-md/code"

export const extensions = core({
  features: [codeBlocks],
  codeLanguages: name => /^(js|javascript)$/i.test(name) ? javascriptLanguage : null,
})
```

### Pipe table syntax

Tables support top-level pipe tables after a blank line, at the beginning of a note or immediately after a heading. Use matching outer pipes on the header and separator or omit both. Each row occupies one Markdown line. Ordinary paragraphs after a table stay outside it. By default, uneven rows show empty cells without rewriting the Markdown on focus. Values beyond a short separator remain visible. The grid displays escaped pipes as ordinary pipes while editing. A borderless table keeps its original style unless an edit would break the grid. For example, typing a heading or a list marker into the first column can add outer pipes around the rows. Undo restores the original text. With `images(resolve)`, cells display Markdown and wiki images. Enter a cell and use an arrow to select its image, then Enter to edit the path or Tab to edit the label. Enter and Tab also work with link suggestions in a cell. Link and tag callbacks receive the parent editor. Without an image resolver the grid shows a label. Rich paste converts common inline formatting, tasks, lists, language-tagged code and simple HTML tables. It discards arbitrary styles. Unapproved tags stay literal. In ordinary paragraphs, incomplete HTML stays editable as text.

### Link and tag suggestions

Pass `suggest(query, signal)` to `internalLinks`. Return an ordered array of `{ target, label?, displayLabel?, detail? }` or a promise of one. Use `target` for the path and fragment, `label` for an alias in the document, and `displayLabel` and `detail` for the menu. The host chooses how to search and which paths to return, including extensions. A query contains the text after `[[` up to the caret, including any `#`, `^` or `|`. The signal lets the host cancel a stale lookup.

- Type `[[` to open the list. Use the arrow keys or hover over an option. Enter accepts it. Shift+Enter keeps the typed target. Escape closes the list.
- With `internalLinks` installed, `【【`, `】】` and `！【【` at the caret expand to `[[`, `]]` and `![[` after typing or pasting. Expansion waits for IME confirmation. Loading a note leaves these characters alone. Set `expandBrackets: false` to disable conversion.
- In wiki format, Tab fills the target and selects any alias for replacement. Without an alias it leaves the caret inside the brackets. Type `#` or `^` to complete the selected file and search headings or blocks. Type `|` for display text.
- Set `format: "markdown"` to insert a Markdown link on Tab or Enter. A block target without a label leaves the caret between the empty brackets.
- Pass `suggestTags(query, signal)` to provide an ordered list of tag names without `#`. Tab completes the next level of a nested tag. Enter appends a space.

The demo indexes headings, block IDs and tags in the local drafts. Type `[[co`, then `#`, then Enter on a heading. Use `[[##` or `[[^^` to search across the three sample notes. Ctrl/Cmd-click a completed link to jump to the target.

### Previews on hover

Hold Cmd on macOS or Ctrl elsewhere and hover over an internal link. Pressing the modifier after moving the pointer onto a link works too. Move the pointer into the card to keep it open. Escape closes it. This works in Source, Live Preview and rendered table cells.

Pass `preview(ref, signal)` to `internalLinks`. Return plain text, a trusted element built by your application, or `undefined` for no card. Promises are supported. Strings are rendered as text. Use the abort signal to stop loading or release resources. Set `previewRequiresModifier: false` for plain hover. The separate `footnotes` feature shows a local definition without a file provider.

### Image selection and editing

The editor keeps each image intact when selecting surrounding text. Another arrow moves past the selected image. Shift with an arrow selects its complete Markdown. Copy, cut and delete work on that Markdown. Enter selects the wiki target or the full destination inside Markdown parentheses, including any title. Tab selects the label. A thumbnail stays visible while you edit. If the host cannot resolve a file, move the cursor onto its notice to reveal the link or click to select its source.

Drag the corner at least five pixels and release to commit a width. Escape cancels a drag. Reset dimensions with `0` or double-click the resize handle.

Click a selected image or press Space to open the gallery. Left and Right cycle through loaded images in the current editor viewport. Double-click to zoom at the pointer or return to the original size. Use `+`, `-`, or Cmd/Ctrl with the wheel to zoom. Drag or scroll to pan. Escape or Space closes the gallery. The resolver receives an `AbortSignal` when a request becomes obsolete. The host chooses which URLs to allow.

With `editorMenu()`, right-click a rendered picture or use Shift+F10 on a selected picture. The menu exposes `copyImage`, `removeImage` and `resetImageSize`. The latter two edit only the Markdown. The underlying file always remains with the host. A raw image link in Source mode supports **Edit link**.

The menu target has `kind: "image"`, the original path in `value`, explicit `width` and `height` if present, and the full Markdown range. **Copy image** writes PNG pixels from the displayed image. This requires the browser Clipboard API and permission to read the canvas. A denied copy emits `pickaxe-image-copy-error` on the image. Hosts can replace the item in `menuItems` to use a native clipboard. The same actions and target are available in the active table cell through `createTables`. An inactive cell keeps its row and column actions.

### Document context menu

Add `editorMenu()` to use right-click or Shift+F10 for links, inline formatting, paragraph styles, clipboard actions and inserting blocks. Leave out this extension to use the browser’s native menu. It also leaves read-only documents and nested table editors to their own handlers.

A right-click leaves the caret in the note or active cell. Arrow keys navigate the menu. Typing goes to the editor and a document change dismisses the menu. Right-clicking a fold arrow or an ellipsis preserves the selection. Shift+F10 moves keyboard focus into the menu. Use Left to return to a parent menu or Escape to dismiss it.

```ts
import { core } from "pickaxe-md/core"
import { editorMenu, runEditorCommand } from "pickaxe-md/context-menu"
import { callouts, insertCallout } from "pickaxe-md/callouts"
import { footnotes, insertFootnote } from "pickaxe-md/footnotes"
import { tables, insertTable } from "pickaxe-md/tables"

const insert = { footnote: insertFootnote, table: insertTable, callout: insertCallout }

export const extensions = [
  core({ features: [tables, footnotes] }), callouts,
  editorMenu({
    insert,
    menuItems(items, context) {
      return [
        { id: "title", label: "Make a title", run: () => context.run("heading1") },
        ...items,
      ]
    },
  }),
]

// Use the same command in a host toolbar.
export const addTable = (view: import("@codemirror/view").EditorView) =>
  runEditorCommand(view, "table", insert)
```

Omit an entry in `insert` to omit that action and its feature import. Code blocks and horizontal rules are always available. To render a custom menu, supply `onContextMenu(event, context, items)`. The callback receives the result of `menuItems`. On Shift+F10 the event’s `clientX` and `clientY` point just below the caret. The context exposes `trigger`, `view`, the full `selection`, and the selected Markdown in `text`. Calling `context.run(command)` restores that selection and ignores the command if the document has changed. Clipboard commands depend on browser permissions.

When the pointer or keyboard caret is over a link, tag, footnote, image or rendered callout, `context.target` describes it. It has `kind`, `value`, and the UTF-16 offsets `from` and `to` in the document. Ordinary text has no target. Link destinations and tag names can be selected with `editLink` and `editTag`. External destinations have a `url` for `copyUrl`. The `openLink` action delegates to the same host callback as a click. The menu offers `deleteFootnote` when a reference has its own unshared definition in the parsed document.

Paragraph actions apply to the lines touched by the current selections. They preserve the selection direction. Inserting a callout selects its type, inserting a table puts the caret in the first header, and inserting a footnote leaves the caret after the reference. Wrapping text in a code block preserves its contents verbatim, including leading numbers.

### Table selection and context menus

The default `tables` feature preserves the original padding and pipes. To match the demo, use `createTables({ formatting: "obsidian" })` instead. Entering a cell in an uneven table can then **change the Markdown on click**. The editor adds outer pipes and aligns columns, including empty cells. Typing adjusts the active column. Undo restores the previous Markdown. Right-clicking or returning from Source alone leaves the text untouched. The editor skips automatic alignment if it could absorb an unrelated pipe row or require more than 16 million characters of padded cells.

Use Tab or Shift-Tab to move between cells, Enter to move down and Shift-Enter for a line break inside the cell. On macOS, Option-Up and Option-Down move within a multiline cell, while Cmd-Up and Cmd-Down jump to the beginning or end of the note. Page Up, Page Down, Ctrl/Cmd-Home and Ctrl/Cmd-End also navigate the parent editor. Add Shift to extend the selection from its position in the Markdown.

An inactive cell displays inline formatting, wiki paths such as `[[Note#Heading]]` as “Note > Heading”, decoded entities, footnotes and hidden comments. Incomplete delimiters stay visible. A click or drag is measured before the cell reveals the Markdown. With `htmlBlocks(allow)`, cells can also display approved inline elements. The static renderer creates only allowed tag names and discards all attributes.

Returning to Live Preview restores the caret or a selection inside a single cell, including reversed ranges and offsets in escaped pipes or `<br>`. A selection across cells stays in the note. Moving up or down into a table uses the Markdown column of the adjacent row. Typing over a document selection replaces exactly the selected Markdown, even at the start or end of the note. Backspace immediately below a table selects it first. Press it again to remove the block. Moving down out of the last row at the end of a note adds one undoable newline so you can keep typing.

Select cells by dragging, Shift-clicking, or pressing Shift with an arrow at a cell boundary. Shift-click between cells to focus the rectangle. Tab or Shift-Tab returns to the original cell caret. Click just above a column or to the left of a row to select it. Drag the grip to reorder it. Hold the pointer at the edge to scroll a large table, or press Escape to cancel. The selection follows the move, with a caret in the first cell. Copy and cut include Markdown, HTML and structured cell data. The copied Markdown keeps the source column widths. Clipboard HTML includes web, mail and relative links. Pasting structured cell data can grow the grid. In an editable cell, plain text including tabs and Markdown pipes stays in that cell. Editors with `richPaste()` can also paste converted HTML into cells. Once a rectangular selection settles, typing and plain paste leave its cells unchanged. Use an arrow or click a cell to resume typing. **Clear cells** keeps the grid dimensions. **Delete cells** removes whole rows or columns when fully selected. Removing the first or last row with a rectangular selection leaves a blank editing line on that side. A document selection that covers a table keeps the grid visible.

Rendered links in cells support dragging when the corresponding host callback is installed. Internal links transfer the target through `dropText`. External links include their label and URL when the destination uses `richPaste()`. A drop into a cell goes through its inline editor, including escaping, undo and host filters.

Use `tables` for the defaults. To customize right-click and Shift+F10, use `createTables(options)` in its place. The factory and all table types are exported by `pickaxe-md/tables`. The built-in menu accepts nested commands, disabled items, separators and an optional `icon(doc)` factory returning a DOM element. `checked` reports formatting at the selection. Use `checkType: "checkbox"` for independent toggles or `"radio"` for exclusive choices. A rectangle takes its formatting from the top-left cell even when selected in reverse. Labels are rendered as text. Use `context.kind` to customize each menu.

| Kind | Default actions |
| --- | --- |
| `cell` | Insert, move, duplicate or delete rows and columns. Align a column or sort its values. |
| `row` | Right-click a row grip to insert, move, duplicate or delete the row. `column` is zero. |
| `column` | Right-click a column grip to sort, insert, move, align, duplicate or delete a column. `row` is zero. |
| `text` | Add a link, format text, use the clipboard or select all text, alongside the cell actions. `textSelection` provides the anchor and head in `cellText`. |
| `selection` | Format a rectangle, choose a highlight color, align columns, clear or delete cells. Empty cells stay empty when formatting. |

Tab, Enter and Escape can move or collapse the text selection without clearing a selected rectangle. An unmodified arrow returns to a corner of that rectangle. Formatting a rectangle with bold or italic selects each affected value in the parent Markdown when multiple cursors are enabled. Navigating into a cell restores a single selection. Ctrl/Cmd+B and Ctrl/Cmd+I also work on rectangles.

```ts
import { core } from "pickaxe-md/core"
import { createTables } from "pickaxe-md/tables"

const grid = createTables({
  menuItems(items, context) {
    if (context.kind === "row" || context.kind === "column" || context.selection) return [
      {
        id: "normalize",
        label: "Normalize cell text",
        run: () => context.updateCells(text => text.normalize("NFC")),
      },
      ...items,
    ]
    return [
      { id: "inspect", label: "Inspect cell", run: () => console.log(context.text) },
      ...items.filter(item => item.id !== "descending"),
      { id: "source", label: "Edit Markdown", separatorBefore: true, run: () => context.run("source") },
    ]
  },
})
export const extensions = core({ features: [grid] })
```

For a host-rendered menu, supply `onContextMenu(event, context, items)`. The callback receives the final items after `menuItems` runs. Use `event.clientX` and `event.clientY` for placement in the editor’s viewport. Shift+F10 anchors the menu below the active cell. Render `children` recursively and call the chosen item’s `run?.()`. You can also call `context.run("duplicateRow")` directly. Built-in commands ignore stale requests after the document changes or the grid unmounts. Set `contextMenu: false` to leave the browser menu untouched, including on the row and column grips. Reconfiguring the preset through a CodeMirror compartment refreshes host callbacks and preserves the active cell selection.

For links, tags or images, inspect `context.target` in the menu hook. Its offsets address `context.cellText`, after decoding escaped pipes and line breaks. On a rendered link, the open and copy actions can run without entering the cell. Inside the cell editor, `editLink` selects the destination, including a wiki alias, and `editTag` selects the name without the hash. The target is `null` on padding, plain text or a rectangle. Exported types include `TableContext`, `TableMenuTarget`, `TableMenuItem` and `TableCommand`.

A host action can call `context.updateCells((text, row, column) => ...)` to transform the clicked cell, the selected rectangle or an entire row or column in one undo step. A grip menu targets its own row or column even when a different rectangle was selected. `context.selection` is only set for `kind: "selection"`. Input and output use the cell editor's Markdown with literal pipes and newlines. The library handles table escaping. Return `undefined` or the original text to skip a cell. Opening the host's UI can move focus. The captured area is still the target until the source changes or the grid is removed.

Rows and columns are zero-based, including the header at row 0. The `trigger` is `"pointer"` or `"keyboard"`. Right-clicking in the active cell's padding sets `onPadding` and offers only text commands by default. The context includes the parent `view`, target `cell` element, `row`, `column`, `rowCount`, `columnCount`, the original column `alignment` or `null`, cell Markdown in `text`, its unescaped `cellText`, and an inclusive `selection` with `top`, `bottom`, `left` and `right` or `null`. Nested cell editors reuse the preset's inline features. Custom features can opt in with `inline: true`. Changes use the parent editor's history.

## Choose individual features

The root entry point provides the preview engine. It imports no feature modules. For example, an editor that only previews headings can use these extensions.

```ts
import { markdown } from "@codemirror/lang-markdown"
import { livePreview } from "pickaxe-md"
import { headings } from "pickaxe-md/headings"

export const extensions = [markdown(), livePreview({ features: [headings] })]
```

| Import | Export | What it does |
| --- | --- | --- |
| `pickaxe-md/headings` | `headings` | Styles ATX headings H1–H6 and hides opening and optional closing hashes. |
| `pickaxe-md/inline` | `inline` | Renders emphasis, inline code, strikethrough, escaped punctuation, and highlights such as `==🔵blue==`. |
| `pickaxe-md/lists` | `lists` | Shows bullets, keeps explicit numbering and indentation, and removes redundant bullets before task markers. |
| `pickaxe-md/tasks` | `tasks` | Toggles a single status character. Space is unchecked. Other symbols, including `?` and `-`, are checked. Only `x` and `X` strike through the label. Read-only editors disable toggling. |
| `pickaxe-md/blocks` | `blocks` | Styles nested quotes, horizontal rules, and editable comments. Markdown inside `%%` stays formatted and dimmed. |
| `pickaxe-md/links` | `links(options)` | Styles external links and tags and accepts the same callbacks as the preset. |
| `pickaxe-md/syntax` | `coreSyntax` | Supplies Markdown parser extensions independently of the editor. |
| `pickaxe-md/editor` | `editorOptions(options)` | Adds display settings, guides, input behavior, and shortcuts independently of preview. |

If your app already configures Markdown, use `coreFeatures` with that parser. Include `coreSyntax` for the extra Lezer nodes used by highlights, strikethrough, comments, tags, and tasks. Install only one Markdown language and one preview engine per editor.

```ts
import { markdown } from "@codemirror/lang-markdown"
import { livePreview } from "pickaxe-md"
import { coreFeatures, coreSyntax } from "pickaxe-md/core"

export const extensions = [
  markdown({ extensions: coreSyntax, addKeymap: false }),
  livePreview({ features: coreFeatures }),
]
```

To add your own rule, implement `PreviewFeature` from `pickaxe-md`. Its `decorate(node, state, ranges)` method can append inline CodeMirror decorations to `ranges`. The engine visits visible syntax nodes. Pass optional `sourceFeatures` to `livePreview` for styling raw Markdown. In the core preset, features with `source: true` also run in Source. Keep all characters visible when `previewMode(state)` is `"source"`. Rules skip active lines by default. Set `reveal: "span"` to skip only selected spans or `reveal: "never"` to manage disclosure inside the rule. The optional `decorateLine(line, tree, ranges, active)` hook receives visible lines outside the current selections. With `reveal: "never"`, it also receives selected lines with `active` set to `true`. For custom disclosure rules, use `previewRanges(state)` from `pickaxe-md`. It keeps the layout steady during a drag and returns an empty list when the editor loses focus. Refocusing reveals the Markdown at the same offsets, including backward selections and multiple cursors. `previewSelection(state)` returns the selection held during the gesture even when the editor is inactive. The underlying `state.selection` updates immediately. Avoid retaining the Lezer cursor, adding block widgets, or replacing text across line breaks.

The styled preset uses system fonts and CSS `light-dark()`. Override `--cm-lp-accent`, `--cm-lp-interactive`, `--cm-lp-muted`, `--cm-lp-border`, and `--cm-lp-selection` on the editor to customize the palette. Style individual elements with `.cm-lp-heading`, `.cm-lp-h1` through `.cm-lp-h6`, `.cm-lp-strong`, `.cm-lp-em`, `.cm-lp-code`, `.cm-lp-bullet`, `.cm-lp-number`, `.cm-lp-task`, `.cm-lp-strike`, `.cm-lp-highlight`, `.cm-lp-quote`, `.cm-lp-rule`, `.cm-lp-comment`, `.cm-lp-tag`, and `.cm-lp-link`.

## Save the original Markdown

Read `view.state.sliceDoc()` when saving. Preview decorations leave the document untouched. Unknown syntax survives edits elsewhere because pickaxe-md never serializes a syntax tree back to Markdown. Recognized Markdown inside an unfamiliar construct may still receive styling.

CodeMirror normalizes line endings to LF by default. For a CRLF file, add `EditorState.lineSeparator.of("\r\n")` from `@codemirror/state` when creating the editor. The host handles mixed line endings, encoding, and byte order marks.
