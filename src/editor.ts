import { formatInline, insertLink } from "./format.js"
import { closeBrackets, closeBracketsKeymap, insertBracket } from "@codemirror/autocomplete"
import { defaultKeymap, deleteLine, deleteToLineEnd, deleteToLineStart, history, historyKeymap, simplifySelection } from "@codemirror/commands"
import { fixedDirection, textFlow, visualEdge, type TextFlow } from "./direction.js"
import { indentParts } from "./indent.js"
import { EditorSelection, EditorState, type Extension, type Range } from "@codemirror/state"
import { Decoration, EditorView, keymap, layer, lineNumbers, RectangleMarker, rectangularSelection, ViewPlugin, type ViewUpdate } from "@codemirror/view"

export interface EditorOptions {
  lineNumbers?: boolean
  readableLineLength?: number
  /** Per-line by default. A fixed direction also applies to nested editors. */
  direction?: TextFlow
  spellcheck?: boolean
  tabSize?: number
  indentationGuides?: boolean
  multipleCursors?: boolean
  autoPair?: boolean
  shortcuts?: boolean
}

const pairedCharacters = ["(", "[", "{", "'", '"', "*", "_", "`"]
const autoPair = EditorState.languageData.of(() => [{ closeBrackets: { brackets: pairedCharacters } }])

// CodeMirror tracks auto-inserted closers, including the second asterisk in
// **. The third backtick starts a block and needs a separate closing line.
const markdownPairs = EditorView.inputHandler.of((view, from, to, char) => {
  const { state } = view
  const { main, ranges } = state.selection
  if (state.readOnly || view.compositionStarted || from !== main.from || to !== main.to || char.length !== 1) return false
  // Passing a generated closer is a cursor move. Recording an identical
  // replacement would merge the next typed word into the previous undo step.
  if (")]}'\"*_`".includes(char) && ranges.every(r => r.empty && state.doc.sliceString(r.head, r.head + 1) === char)) {
    const skip = insertBracket(state, char)
    if (skip?.selection && skip.newDoc.eq(state.doc)) {
      view.dispatch({ selection: skip.selection, scrollIntoView: true, userEvent: "select" })
      return true
    }
  }
  const wrapOnly = "=~%$".includes(char)
  if (wrapOnly ? ranges.some(r => r.empty) : !pairedCharacters.includes(char)) return false
  const multilineSelection = ranges.some(range => range.to > state.doc.lineAt(range.from).to)
  const mixed = multilineSelection && ranges.some(range => range.empty)
  let custom = mixed
  const changes = state.changeByRange(range => {
    const { from, to } = range
    const literal = () => ({ changes: { from, to, insert: char }, range: EditorSelection.cursor(from + 1) })
    if (mixed) return literal()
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
    if (!range.empty && (wrapOnly || multilineSelection)) {
      custom = true
      const close = ")]}"[["(", "[", "{"].indexOf(char)] ?? char
      if (multiline && !wrapOnly && char !== "`") {
        return { changes: { from, to, insert: char + close }, range: EditorSelection.cursor(from + 1) }
      }
      return { changes: [{ from, insert: char }, { from: to, insert: close }],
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

const directions = {
  auto: Decoration.line({ attributes: { dir: "auto" } }),
  ltr: Decoration.line({ attributes: { dir: "ltr" } }),
  rtl: Decoration.line({ attributes: { dir: "rtl" } }),
}

function directionLines(view: EditorView) {
  const { doc } = view.state
  const lines: Range<Decoration>[] = []
  let direction: TextFlow = "auto"
  for (const block of view.viewportLineBlocks) {
    const row = doc.lineAt(block.from)
    direction = textFlow(row.text, direction)
    lines.push(directions[direction].range(row.from))
  }
  return Decoration.set(lines)
}

const lineDirections = ViewPlugin.define(view => ({
  decorations: directionLines(view),
  update(update) {
    if (update.docChanged || update.viewportChanged || update.heightChanged) this.decorations = directionLines(update.view)
  },
}), { decorations: instance => instance.decorations })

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

// Preserve CodeMirror's atomic ranges, history and multi-cursor handling.
function deleteToEdge(end: boolean) {
  return (view: EditorView) => {
    if (view.composing || view.state.selection.ranges.some(r => r.empty &&
        visualEdge(view, r, end).head !== view.moveToLineBoundary(r, end, false).head)) return false
    return (end ? deleteToLineEnd : deleteToLineStart)(view)
  }
}

export function editorOptions(options: EditorOptions = {}): Extension {
  const extensions: Extension[] = [selectionLayers]
  if (options.lineNumbers) extensions.push(lineNumbers())
  if (options.tabSize) extensions.push(EditorState.tabSize.of(options.tabSize))
  if (options.direction && options.direction !== "auto") {
    extensions.push(fixedDirection.of(options.direction), EditorView.contentAttributes.of({ dir: options.direction }))
  } else extensions.push(EditorView.perLineTextDirection.of(true), lineDirections)
  if (options.spellcheck !== undefined) extensions.push(EditorView.contentAttributes.of({ spellcheck: String(options.spellcheck) }))
  if (options.readableLineLength) extensions.push(EditorView.lineWrapping, EditorView.theme({
    ".cm-content": { maxWidth: options.readableLineLength + "ch", marginInline: "auto", minWidth: "0" },
  }))
  if (options.indentationGuides !== false) extensions.push(indentationGuides)
  if (options.multipleCursors !== false) extensions.push(
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of(event => event.altKey && !event.ctrlKey && !event.metaKey),
    rectangularSelection({ eventFilter: e => e.button === 1 || e.button === 0 && e.altKey && e.shiftKey }),
    keymap.of([{ key: "Escape", run: simplifySelection }]),
  )
  if (options.autoPair !== false) extensions.push(autoPair, markdownPairs, closeBrackets(), keymap.of(closeBracketsKeymap))
  if (options.shortcuts !== false) extensions.push(history(), keymap.of([
    { mac: "Cmd-Backspace", run: deleteToEdge(false) },
    { mac: "Cmd-Delete", run: deleteToEdge(true) },
    { key: "Mod-b", run: view => formatInline(view, "bold") },
    { key: "Mod-i", run: view => formatInline(view, "italic") },
    { key: "Mod-k", run: view => insertLink(view) },
    { key: "Mod-/", run: view => formatInline(view, "comment") },
    { key: "Mod-d", run: deleteLine },
    ...historyKeymap, ...defaultKeymap,
  ]))
  return extensions
}
