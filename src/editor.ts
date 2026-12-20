import { formatInline } from "./format.js"
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, simplifySelection } from "@codemirror/commands"
import { indentParts } from "./indent.js"
import { EditorSelection, EditorState, type Extension, type Range } from "@codemirror/state"
import { Decoration, EditorView, keymap, layer, lineNumbers, RectangleMarker, rectangularSelection, ViewPlugin, type ViewUpdate } from "@codemirror/view"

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

// Only remove closers inserted by the immediately preceding input. An identical
// run of characters in an existing document is ordinary editable Markdown.
const freshPair = new WeakMap<EditorState, string>()

function deleteFreshPair(view: EditorView) {
  const { state } = view
  const pair = freshPair.get(state)
  if (!pair || state.readOnly || view.composing) return false
  const { head } = state.selection.main
  if (state.doc.sliceString(head - pair.length, head + pair.length) !== pair + pair) return false
  view.dispatch({
    changes: { from: head - pair.length, to: head + pair.length },
    selection: { anchor: head - pair.length },
    userEvent: "delete.backward",
  })
  return true
}

function toggleEmphasis(delimiter: "*" | "**") {
  return (view: EditorView) => {
    const { state } = view
    if (state.readOnly) return false
    const size = delimiter.length
    if (freshPair.get(state) === delimiter) return deleteFreshPair(view)
    if (!formatInline(view, size === 1 ? "italic" : "bold")) return false
    if (state.selection.ranges.length === 1 && state.selection.main.empty &&
        view.state.doc.length === state.doc.length + size * 2) freshPair.set(view.state, delimiter)
    return true
  }
}

const pairedCharacters = ["(", "[", "{", "'", '"', "*", "_", "`"]
const autoPair = EditorState.languageData.of(() => [{ closeBrackets: { brackets: pairedCharacters } }])

// CodeMirror tracks auto-inserted closers, including the second asterisk in
// **. The third backtick starts a block and needs a separate closing line.
const markdownPairs = EditorView.inputHandler.of((view, from, to, char) => {
  const { state } = view
  const { main, ranges } = state.selection
  if (state.readOnly || view.compositionStarted || from !== main.from || to !== main.to || char.length !== 1) return false
  const wrapOnly = "=~%$".includes(char)
  if (wrapOnly ? ranges.some(r => r.empty) : !pairedCharacters.includes(char)) return false
  let custom = false
  const changes = state.changeByRange(range => {
    const { from, to } = range
    const literal = () => ({ changes: { from, to, insert: char }, range: EditorSelection.cursor(from + 1) })
    const line = state.doc.lineAt(from)
    const prefix = line.text.slice(0, from - line.from)
    const triple = char === "`" && prefix.endsWith("``") && !prefix.endsWith("```")
    const multiline = to > line.to
    if (triple) {
      custom = true
      const match = /^([>\s]*)(?:[-+*] |\d+[.)] )?/.exec(prefix)!
      const indent = match[1].padEnd(match[0].length)
      const next = state.lineBreak + indent
      if (range.empty) return { changes: { from, insert: char + next + char.repeat(3) }, range: EditorSelection.cursor(from + 1) }
      const left = char + (from === line.to ? "" : next)
      const right = (to === state.doc.lineAt(to).from ? "" : next) + char
      const shift = state.toText(left).length
      return { changes: [{ from, insert: left }, { from: to, insert: right }],
        range: EditorSelection.range(range.anchor + shift, range.head + shift) }
    }
    if (!range.empty && (wrapOnly || multiline)) {
      custom = true
      if (!wrapOnly && char !== "`") {
        const close = ")]}"[["(", "[", "{"].indexOf(char)] ?? char
        return { changes: { from, to, insert: char + close }, range: EditorSelection.cursor(from + 1) }
      }
      return { changes: [{ from, insert: char }, { from: to, insert: char }],
        range: EditorSelection.range(range.anchor + 1, range.head + 1) }
    }
    // Markdown punctuation next to a word, an escape or another mark stays
    // literal. Let closeBrackets handle previously inserted matching closers.
    const next = line.text[from - line.from]
    if (range.empty && !["(", "[", "{"].includes(char) && next !== char &&
        (/\S$/.test(prefix) || (next && /\S/.test(next)))) custom = true
    return literal()
  })
  if (!custom) return false
  view.dispatch(changes, { userEvent: "input.type", scrollIntoView: true })
  return true
})

const interval = Decoration.mark({ class: "cm-lp-indent" })
const activeInterval = Decoration.mark({ class: "cm-lp-indent cm-lp-indent-active" })
const guided = Decoration.line({ class: "cm-lp-guides" })

function guides(view: EditorView) {
  const { state } = view
  const ranges: Range<Decoration>[] = []
  const current = state.doc.lineAt(state.selection.main.from)
  const depth = indentParts(current.text).depth
  let last = 0, active = true
  for (const { from, to } of view.visibleRanges) {
    const end = state.doc.lineAt(to).number
    for (let i = Math.max(last + 1, state.doc.lineAt(from).number); i <= end; i++) {
      const row = state.doc.line(i)
      const start = /^(?:> ?)+/.exec(row.text)?.[0].length ?? 0
      const { full, depth: count } = indentParts(row.text.slice(start))
      if (i > current.number && count <= depth && row.text.trim()) active = false
      if (!count) continue
      ranges.push(guided.range(row.from))
      const pos = row.from + start
      for (let offset = 0, n = 0; offset < full.length; n++) {
        const step = full[offset] === "\t" ? 1 : 4
        const mark = active && i > current.number && n === depth ? activeInterval : interval
        ranges.push(mark.range(pos + offset, pos + offset + step))
        offset += step
      }
    }
    last = end
  }
  return Decoration.set(ranges, true)
}

export const indentationGuides = [
  EditorView.baseTheme({
    ".cm-content": { "--cm-lp-group": "var(--cm-lp-tab, 2.25em)" },
    ".cm-line.cm-lp-guides": { position: "relative" },
    ".cm-lp-indent": { display: "inline-block", width: "var(--cm-lp-group)", textIndent: "0", whiteSpace: "pre" },
    ".cm-lp-code-line .cm-lp-indent": { width: "4ch" },
    ".cm-lp-indent::before": {
      content: '""', position: "absolute", insetBlock: "0", marginInlineStart: ".85em", pointerEvents: "none",
      borderInlineEnd: "1px solid light-dark(#0002, #ffffff1f)",
    },
    ".cm-lp-indent-active::before": { borderColor: "light-dark(#0004, #ffffff4d)" },
  }),
  ViewPlugin.define(view => ({
    decorations: guides(view),
    update(update) {
      if (update.docChanged || update.viewportChanged || update.selectionSet)
        this.decorations = guides(update.view)
    },
  }), { decorations: value => value.decorations }),
]

// Leave the primary selection to the browser. Its native highlight follows
// text runs, empty lines and block padding, even across a wrapped line.
function selectionChanged(update: ViewUpdate) {
  return update.selectionSet || update.docChanged || update.viewportChanged || update.focusChanged
}

const selectionLayers = [
  layer({
    above: false,
    class: "cm-lp-extra-ranges",
    update: selectionChanged,
    markers(view) {
      const { main, ranges } = view.state.selection
      return ranges.flatMap(range => range === main || range.empty ? [] :
        RectangleMarker.forRange(view, "cm-selectionBackground", range))
    },
  }),
  layer({
    above: true,
    class: "cm-lp-cursors",
    mount(dom) { dom.classList.add("cm-cursorLayer") },
    update(update, dom) {
      if (update.selectionSet) dom.style.animationName = dom.style.animationName === "cm-blink" ? "cm-blink2" : "cm-blink"
      return selectionChanged(update)
    },
    markers(view) {
      const { main, ranges } = view.state.selection
      return ranges.flatMap(range => {
        if (range === main && range.empty) return []
        const caret = range.empty ? range : EditorSelection.cursor(range.head, range.head === range.to ? -1 : 1)
        const name = range === main ? "cm-cursor-primary" : "cm-cursor-secondary"
        return RectangleMarker.forRange(view, "cm-cursor " + name, caret)
      })
    },
  }),
  // A host may install its own drawSelection() via basicSetup.
  EditorView.baseTheme({
    ".cm-scroller:has(> .cm-selectionLayer) > :is(.cm-lp-cursors,.cm-lp-extra-ranges)": { display: "none" },
  }),
]

export function editorOptions(options: EditorOptions = {}): Extension {
  const extensions: Extension[] = [selectionLayers]
  if (options.lineNumbers) extensions.push(lineNumbers())
  if (options.tabSize) extensions.push(EditorState.tabSize.of(options.tabSize))
  if (options.direction) extensions.push(EditorView.contentAttributes.of({ dir: options.direction }))
  if (options.spellcheck !== undefined) extensions.push(EditorView.contentAttributes.of({ spellcheck: String(options.spellcheck) }))
  if (options.readableLineLength) extensions.push(EditorView.lineWrapping, EditorView.theme({
    ".cm-content": { maxWidth: options.readableLineLength + "ch", marginInline: "auto", minWidth: "0" },
  }))
  if (options.indentationGuides !== false) extensions.push(indentationGuides)
  if (options.multipleCursors !== false) extensions.push(
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of(event => event.altKey && !event.ctrlKey && !event.metaKey),
    rectangularSelection({ eventFilter: e => e.button === 1 || e.altKey && e.shiftKey }),
    keymap.of([{ key: "Escape", run: simplifySelection }]),
  )
  if (options.autoPair !== false) extensions.push(autoPair, markdownPairs, closeBrackets(), keymap.of([{ key: "Backspace", run: deleteFreshPair }, ...closeBracketsKeymap]))
  if (options.shortcuts !== false) extensions.push(history(), keymap.of([
    { key: "Mod-b", run: toggleEmphasis("**") },
    { key: "Mod-i", run: toggleEmphasis("*") },
    ...historyKeymap, ...defaultKeymap,
  ]))
  return extensions
}
