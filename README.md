# pickaxe-md

A Markdown editor toolkit for CodeMirror 6. Our goal is feature and interaction parity with [Obsidian’s Markdown editor](https://obsidian.md/help/edit-and-read). We want typing, selecting text, and switching between Live Preview and Source to feel as close to Obsidian as possible.

The `core()` preset includes inline formatting, headings, lists, tasks, blockquotes, dividers, comments, tags, and external links. Move a cursor into a formatted span to edit its markers while adjacent spans stay formatted. Source shows the whole document as written. See the [parity table](https://github.com/illkle/pickaxe-md/blob/main/ROADMAP.md) for current limits and missing features.

## Try the editor

Run `npm ci` and `npm run demo` in the checkout, then open [the local demo](http://127.0.0.1:5303/). Set `PORT` to change the loopback port. The demo loads the same sample note as the browser tests. Edits stay in the current browser’s local storage. Switch between Live Preview and Source to compare the rendered note with its Markdown.

## Install from a local archive

In the library checkout, use Node.js 26 and npm to build and test the package.

```sh
npm ci
npm test
npm run test:browser  # requires a local installation of Google Chrome
npm pack
```

In your application, replace the path below with the archive you just built.

```sh
npm install /path/to/pickaxe-md-0.1.0.tgz \
  @codemirror/state@6 @codemirror/view@6 @codemirror/language@6 \
  @codemirror/commands@6 @codemirror/autocomplete@6 \
  @codemirror/lang-markdown@6 @lezer/common@1 @lezer/markdown@1
```

The package is private and ships as ESM with TypeScript declarations. Keep one copy of each CodeMirror package in your app. Install all the peers above for `pickaxe-md/core`. The root engine only requires state, view, language, and Lezer common. The editor helpers use commands and autocomplete. The syntax extension uses Lezer Markdown.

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

Call `dispose()` when removing the editor. Use `core({ mode: "source" })` to start in Source mode. Switching modes preserves the selection and adds no undo step. The preset includes history and key bindings. Ctrl/Cmd+B and Ctrl/Cmd+I toggle bold and italic. Pressing Backspace immediately after inserting an empty Markdown pair removes the generated pair. The same keystroke inside an existing note keeps normal deletion behavior.

## Configure editing

Pass these options directly to `core()`. Except for `appearance`, the display and input settings also work with the standalone `editorOptions()` extension.

| Option | Default | Behavior |
| --- | --- | --- |
| `appearance` (preset only) | `"auto"` | Follow the system color scheme or select `"light"` or `"dark"`. Pass `false` to keep host typography, palette, and default width. |
| `readableLineLength` | `80` in the styled preset | Limit the writing area in `ch`. Use `0` for full width. The standalone editor helpers leave the width unchanged by default. |
| `lineNumbers` | Off | Show the line number gutter. |
| `direction`, `spellcheck`, `tabSize` | CodeMirror defaults | Set `"ltr"` or `"rtl"`, browser spellcheck, and tab width in columns. |
| `indentationGuides` | On | Draw vertical guides at parent list markers, including wrapped lines. |
| `multipleCursors` | On | Alt/Option-click to add a cursor, Shift-Alt-drag for a rectangle, Escape to simplify the selection. |
| `autoPair` | On | Pair brackets, quotes, and Markdown delimiters. Typing a delimiter around a selection keeps the text selected. |
| `shortcuts` | On | Install history, default editing and navigation keys, and Markdown list keys. Disable when the host supplies them. CodeMirror handles clipboard events. |

Use `core({ onOpenLink, onTagClick })` for host actions. Ctrl/Cmd-click a previewed HTTP(S) or mailto link, bare web address, or email address to call `onOpenLink(url, view)`. The same gesture on a tag calls `onTagClick(tag, view)` with the original spelling, excluding the hash. Ordinary clicks edit the source. The host validates destinations and decides whether to open or search. The library never initiates a request.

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

To add your own rule, implement `PreviewFeature` from `pickaxe-md`. Its `decorate(node, state, ranges)` method can append inline CodeMirror decorations to `ranges`. The engine visits visible syntax nodes. Rules skip active lines by default. Set `reveal: "span"` to skip only selected spans or `reveal: "never"` to manage disclosure inside the rule. The optional `decorateLine(line, tree, ranges, active)` hook receives visible lines outside the current selections. With `reveal: "never"`, it also receives selected lines with `active` set to `true`. Avoid retaining the Lezer cursor, adding block widgets, or replacing text across line breaks.

The styled preset uses system fonts and CSS `light-dark()`. Override `--cm-lp-accent`, `--cm-lp-interactive`, `--cm-lp-muted`, `--cm-lp-border`, and `--cm-lp-selection` on the editor to customize the palette. Style individual elements with `.cm-lp-heading`, `.cm-lp-h1` through `.cm-lp-h6`, `.cm-lp-strong`, `.cm-lp-em`, `.cm-lp-code`, `.cm-lp-bullet`, `.cm-lp-number`, `.cm-lp-task`, `.cm-lp-strike`, `.cm-lp-highlight`, `.cm-lp-quote`, `.cm-lp-rule`, `.cm-lp-comment`, `.cm-lp-tag`, and `.cm-lp-link`.

## Save the original Markdown

Read `view.state.sliceDoc()` when saving. Preview decorations leave the document untouched. Unknown syntax survives edits elsewhere because pickaxe-md never serializes a syntax tree back to Markdown. Recognized Markdown inside an unfamiliar construct may still receive styling.

CodeMirror normalizes line endings to LF by default. For a CRLF file, add `EditorState.lineSeparator.of("\r\n")` from `@codemirror/state` when creating the editor. The host handles mixed line endings, encoding, and byte order marks.
