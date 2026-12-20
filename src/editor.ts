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

// Extend CodeMirror's quote and bracket handling for doubled Markdown delimiters.
const markdownPairs = EditorView.inputHandler.of((view, from, to, char) => {
  const { state } = view
  const main = state.selection.main
  if (state.readOnly || view.compositionStarted || from !== main.from || to !== main.to ||
      !/^[*_~=%`]$/.test(char)) return false
  // Turning two auto-paired marks into a fence should leave exactly three.
  if ((char === "`" || char === "~") && freshPair.has(state) &&
      state.doc.lineAt(from).text.trim() === char.repeat(4)) {
    view.dispatch({ changes: { from, to: from + 2, insert: char },
      selection: { anchor: from + 1 }, userEvent: "input.type" })
    return true
  }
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
    if (before.endsWith("\\")) {
      let start = from - 1
      while (start > 0 && doc.sliceString(start - 1, start) === "\\") start--
      if ((from - start) % 2) return literal()
    }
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
  const pair = doubled ? char + char : char
  if (main.empty && state.selection.ranges.length === 1 &&
      view.state.doc.length === doc.length + 1 + pair.length &&
      view.state.doc.sliceString(from + 1 - pair.length, from + 1 + pair.length) === pair + pair) {
    freshPair.set(view.state, pair)
  }
  return true
})

// Do not leave an extra asterisk when the user starts a bulleted list.
const startBullet = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view
  if (text !== " " || freshPair.get(state) !== "*" || from !== to ||
      state.readOnly || view.compositionStarted || from !== state.doc.lineAt(from).to - 1 ||
      !/^\s*\*\*$/.test(state.doc.lineAt(from).text)) return false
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
  if (options.autoPair !== false) extensions.push(startBullet, markdownPairs, closeBrackets(), keymap.of([{ key: "Backspace", run: deleteFreshPair }, ...closeBracketsKeymap]))
  if (options.shortcuts !== false) extensions.push(history(), keymap.of([
    { key: "Mod-b", run: toggleEmphasis("**") },
    { key: "Mod-i", run: toggleEmphasis("*") },
    ...historyKeymap, ...defaultKeymap,
  ]))
  return extensions
}
