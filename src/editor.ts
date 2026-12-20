import type { SyntaxNode } from "@lezer/common"
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, simplifySelection } from "@codemirror/commands"
import { syntaxTree } from "@codemirror/language"
import { countColumn, EditorSelection, EditorState, type Extension, type Range } from "@codemirror/state"
import { Decoration, Direction, EditorView, keymap, layer, lineNumbers, RectangleMarker, rectangularSelection, ViewPlugin, type ViewUpdate } from "@codemirror/view"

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
    const type = size === 1 ? "Emphasis" : "StrongEmphasis"
    const changes = state.changeByRange(range => {
      const { from, to } = range
      // Only remove delimiters belonging to the same parsed span. This also
      // handles underscore markup and avoids turning **bold** into *bold* on Mod-i.
      for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(from, 1); n; n = n.parent) {
        if (n.name !== type) continue
        if (range.empty && from === n.to - size) return { range: EditorSelection.cursor(n.to) }
        const all = from === n.from && to === n.to
        const inside = !range.empty && from >= n.from + size && to <= n.to - size &&
          from - n.from <= 3 && n.to - to <= 3 &&
          /^[*_]+$/.test(state.doc.sliceString(n.from, from)) &&
          /^[*_]+$/.test(state.doc.sliceString(to, n.to))
        if (!all && !inside) continue
        const left = all ? from : from - size
        const end = all ? to - 2 * size : to - size
        return {
          changes: [{ from: n.from, to: n.from + size }, { from: n.to - size, to: n.to }],
          range: range.head < range.anchor ? EditorSelection.range(end, left) : EditorSelection.range(left, end),
        }
      }
      return {
        changes: [{ from, insert: delimiter }, { from: to, insert: delimiter }],
        range: EditorSelection.range(range.anchor + size, range.head + size),
      }
    })
    view.dispatch(changes, { userEvent: "input.format", scrollIntoView: true })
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
        backgrounds.push(`linear-gradient(#8884,#8884) ${edge} calc(${column}ch + var(--cm-lp-guide-offset, .5ch)) top / 1px 100% no-repeat`)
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
      content: '""', position: "absolute", inset: "0 6px", pointerEvents: "none",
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
