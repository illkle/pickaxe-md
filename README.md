# pickaxe-md

A Markdown editor toolkit for CodeMirror 6. Our goal is feature and interaction parity with [Obsidian’s Markdown editor](https://obsidian.md/help/edit-and-read). We want typing, selecting text, and switching between Live Preview and Source to feel as close to Obsidian as possible.

Today, `core()` covers headings, bold, italics, inline code, lists, and checkboxes. Live Preview reveals the Markdown on every line touched by a cursor or selection. Source shows the whole document as written. See the [parity table](https://github.com/illkle/pickaxe-md/blob/main/ROADMAP.md) for current limits and missing features.

## Install from a local archive

In the library checkout, use Node.js 26 and npm to build and test the package.

```sh
npm ci
npm test
npm pack
```

In your application, replace the path below with the archive you just built.

```sh
npm install /path/to/pickaxe-md-0.1.0.tgz \
  @codemirror/state@6 @codemirror/view@6 @codemirror/language@6 \
  @codemirror/lang-markdown@6 @lezer/common@1 @lezer/markdown@1
```

The package is private and ships as ESM with TypeScript declarations. Keep one copy of each CodeMirror package in your app. The Markdown peers are required for `pickaxe-md/core` and optional for the individual rules.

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

Call `dispose()` when removing the editor. Use `core({ mode: "source" })` to start in Source mode. Switching modes preserves the selection and adds no undo step. The host can install history and key bindings separately.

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
| `pickaxe-md/inline` | `inline` | Renders bold, italic, nested emphasis, and inline code. |
| `pickaxe-md/lists` | `lists` | Shows bullets, keeps explicit numbering and indentation, and removes redundant bullets before task markers. |
| `pickaxe-md/tasks` | `tasks` | Turns `[ ]`, `[x]`, and `[X]` in task lists into checkboxes. Each click edits one character. Read-only editors disable them. |

If your app already configures Markdown, use `coreFeatures` with that parser. Include Lezer’s `TaskList` extension for checkboxes. Install only one Markdown language and one preview engine per editor.

```ts
import { markdown } from "@codemirror/lang-markdown"
import { TaskList } from "@lezer/markdown"
import { livePreview } from "pickaxe-md"
import { coreFeatures } from "pickaxe-md/core"

export const extensions = [
  markdown({ extensions: TaskList, addKeymap: false }),
  livePreview({ features: coreFeatures }),
]
```

To add your own rule, implement `PreviewFeature` from `pickaxe-md`. Its `decorate(node, state, ranges)` method can append inline CodeMirror decorations to `ranges`. The engine visits visible syntax nodes and skips nodes being edited. Avoid retaining the Lezer cursor, adding block widgets, or replacing text across line breaks.

Override the default theme with `.cm-lp-heading`, `.cm-lp-h1` through `.cm-lp-h6`, `.cm-lp-strong`, `.cm-lp-em`, `.cm-lp-code`, `.cm-lp-bullet`, `.cm-lp-number`, and `.cm-lp-task`.

## Save the original Markdown

Read `view.state.sliceDoc()` when saving. Preview decorations leave the document untouched. Unknown syntax survives edits elsewhere because pickaxe-md never serializes a syntax tree back to Markdown. Recognized Markdown inside an unfamiliar construct may still receive styling.

CodeMirror normalizes line endings to LF by default. For a CRLF file, add `EditorState.lineSeparator.of("\r\n")` from `@codemirror/state` when creating the editor. The host handles mixed line endings, encoding, and byte order marks.
