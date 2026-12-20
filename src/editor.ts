import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, simplifySelection } from "@codemirror/commands"
import { syntaxTree } from "@codemirror/language"
import { countColumn, EditorSelection, EditorState, type Extension, type Range } from "@codemirror/state"
import { Decoration, Direction, drawSelection, EditorView, keymap, lineNumbers, rectangularSelection, ViewPlugin } from "@codemirror/view"

export interface EditorOptions {
  lineNumbers?: boolean
  readableLineLength?: number
  direction?: "ltr" | "rtl"
  spellcheck?: boolean
  tabSize?: number
  indentationGuides?: boolean
  multipleCursors?: boolean
  autoPair?: boolean
  shortcuts?: boolean
}

const pendingBullet = new WeakSet<EditorState>()

// Extend CodeMirror's quote and bracket handling for doubled Markdown delimiters.
const markdownPairs = EditorView.inputHandler.of((view, from, to, char) => {
  const { state } = view
  const main = state.selection.main
  if (state.readOnly || view.compositionStarted || from !== main.from || to !== main.to ||
      !/^[*_~=%`]$/.test(char)) return false
  const doubled = "~=%".includes(char)
  const { doc } = state
  const changes = state.changeByRange(range => {
    const { from, to } = range
    const before = doc.sliceString(Math.max(0, from - 2), from)
    const after = doc.sliceString(to, to + 2)
    const pair = doubled ? char + char : char
    if (!range.empty) {
      // A single keystroke already wrapped this selection in a double delimiter.
      if (doubled && before === pair && after === pair) return { range }
      return {
        changes: [{ from, insert: pair }, { from: to, insert: pair }],
        range: EditorSelection.range(range.anchor + pair.length, range.head + pair.length),
      }
    }
    const literal = () => ({ changes: { from, insert: char }, range: EditorSelection.cursor(from + 1) })
    if (before.endsWith("\\")) return literal()
    const second = before.endsWith(char) && !before.endsWith(char + char)
    if (after.startsWith(char)) {
      // Only step over delimiters that close an existing Markdown span.
      const node = syntaxTree(state).resolveInner(from, 1)
      if (["EmphasisMark", "CodeMark", "StrikethroughMark", "HighlightMark"].includes(node.name) &&
          node.parent?.lastChild?.from === node.from) return { range: EditorSelection.cursor(from + 1) }
      if (node.name === "InlineComment" && from >= node.to - 2) return { range: EditorSelection.cursor(from + 1) }
    }
    for (let node = syntaxTree(state).resolveInner(from, -1); node.parent; node = node.parent) {
      if (node.name === "FencedCode" || node.name === "CodeBlock" ||
          (node.name === "InlineCode" && from < node.to)) return literal()
    }
    const startsWord = !/[\p{L}\p{N}]/u.test(before.slice(-1))
    const canClose = !after || /^[\s.,;:!?)\]}]/.test(after) || (second && after.startsWith(char))
    if ((!second && (doubled || !startsWord)) || !canClose) return literal()
    return { changes: { from, insert: char + pair }, range: EditorSelection.cursor(from + 1) }
  })
  view.dispatch(changes, { userEvent: "input.type", scrollIntoView: true })
  if (char === "*" && main.empty && state.selection.ranges.length === 1 &&
      view.state.doc.length === doc.length + 2 && /^\s*\*\*$/.test(view.state.doc.lineAt(from).text)) {
    pendingBullet.add(view.state)
  }
  return true
})

// Do not leave an extra asterisk when the user starts a bulleted list.
const startBullet = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view
  if (text !== " " || !pendingBullet.has(state) || from !== to ||
      state.readOnly || view.compositionStarted || from !== state.doc.lineAt(from).to - 1) return false
  pendingBullet.delete(state)
  view.dispatch({ changes: { from, to: from + 1, insert: " " }, selection: { anchor: from + 1 }, userEvent: "input.type" })
  return true
})

function guides(view: EditorView) {
  const { state } = view
  const tree = syntaxTree(state)
  const ranges: Range<Decoration>[] = []
  let last = 0
  for (const { from, to } of view.visibleRanges) {
    const end = state.doc.lineAt(to).number
    for (let i = Math.max(last + 1, state.doc.lineAt(from).number); i <= end; i++) {
      const line = state.doc.line(i)
      const indent = line.text.search(/\S/)
      if (indent < 1) continue
      const backgrounds: string[] = []
      const edge = view.textDirection === Direction.RTL ? "right" : "left"
      for (let n = tree.resolveInner(line.from + indent, 1).parent; n; n = n.parent) {
        if (n.name !== "ListItem" || n.from >= line.from) continue
        const parent = state.doc.lineAt(n.from)
        const column = countColumn(parent.text.slice(0, n.from - parent.from), state.tabSize)
        backgrounds.push(`linear-gradient(#8885,#8885) ${edge} ${column + 0.5}ch top / 1px 100% no-repeat`)
      }
      if (backgrounds.length) {
        ranges.push(Decoration.line({ attributes: {
          class: "cm-lp-guides", style: "--cm-lp-guides:" + backgrounds.join(","),
        } }).range(line.from))
      }
    }
    last = end
  }
  return Decoration.set(ranges)
}

const indentationGuides = [
  EditorView.baseTheme({
    ".cm-line.cm-lp-guides": { position: "relative" },
    ".cm-lp-guides::before": {
      content: '""', position: "absolute", inset: "0 2px", pointerEvents: "none",
      background: "var(--cm-lp-guides)",
    },
  }),
  ViewPlugin.define(view => ({
    decorations: guides(view),
    update(update) {
      if (update.docChanged || update.viewportChanged || update.geometryChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = guides(update.view)
      }
    },
  }), { decorations: value => value.decorations }),
]

export function editorOptions(options: EditorOptions = {}): Extension {
  const extensions: Extension[] = []
  if (options.lineNumbers) extensions.push(lineNumbers())
  if (options.tabSize) extensions.push(EditorState.tabSize.of(options.tabSize))
  if (options.direction) extensions.push(EditorView.contentAttributes.of({ dir: options.direction }))
  if (options.spellcheck !== undefined) extensions.push(EditorView.contentAttributes.of({ spellcheck: String(options.spellcheck) }))
  if (options.readableLineLength) extensions.push(EditorView.lineWrapping, EditorView.theme({
    ".cm-content": { maxWidth: options.readableLineLength + "ch", marginInline: "auto", minWidth: "0" },
  }))
  if (options.indentationGuides !== false) extensions.push(indentationGuides)
  if (options.multipleCursors !== false) extensions.push(
    EditorState.allowMultipleSelections.of(true), drawSelection(),
    EditorView.clickAddsSelectionRange.of(event => event.altKey),
    rectangularSelection({ eventFilter: e => e.button === 1 || e.altKey && e.shiftKey }),
    keymap.of([{ key: "Escape", run: simplifySelection }]),
  )
  if (options.autoPair !== false) extensions.push(startBullet, markdownPairs, closeBrackets(), keymap.of(closeBracketsKeymap))
  if (options.shortcuts !== false) extensions.push(history(), keymap.of([...historyKeymap, ...defaultKeymap]))
  return extensions
}
