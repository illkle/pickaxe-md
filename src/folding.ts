import { countColumn, EditorSelection, EditorState, Prec, type Range, type StateEffect } from "@codemirror/state"
import { codeFolding, foldedRanges, foldEffect, foldService, syntaxTree, unfoldAll, unfoldEffect } from "@codemirror/language"
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type Command } from "@codemirror/view"
import type { Tree } from "@lezer/common"
import { previewMode, setPreviewMode } from "./index.js"
export { unfoldAll }

interface Section {
  from: number
  to: number
  level: number
}

const cache = new WeakMap<Tree, Map<number, Section>>()

// Include blank lines before the next heading. The next arrow key should land
// on that heading, even when several blank lines separate the two sections.
function sections(state: EditorState) {
  const tree = syntaxTree(state)
  const cached = cache.get(tree)
  if (cached) return cached
  const result = new Map<number, Section>()
  const stack: Section[] = []
  tree.iterate({ enter(n) {
    if (n.name === "Document" || n.name === "BlockComment" || n.name === "BulletList" || n.name === "OrderedList") return
    const heading = /^(ATX|Setext)Heading(\d)$/.exec(n.name)
    if (heading ? n.node.parent?.name !== "Document" : n.name !== "ListItem") return false
    const line = state.doc.lineAt(n.from)
    const level = heading ? Number(heading[2]) : 0
    const section = { from: line.to, to: n.to, level }
    if (level) {
      while (stack.length && stack.at(-1)!.level >= level) stack.pop()!.to = line.from - 1
      section.to = tree.length
      stack.push(section)
    }
    result.set(line.from, section)
    if (level) return false
  } })
  for (const [pos, section] of result) {
    if (section.to <= section.from) result.delete(pos)
  }
  cache.set(tree, result)
  return result
}

function closed(state: EditorState, section: Section) {
  let found = false
  foldedRanges(state).between(section.from, section.from, from => {
    if (from === section.from) found = true
  })
  return found
}

// A direct round trip through the disclosure arrow restores the editing
// position. Once the cursor or document changes, the saved position expires.
const returnTo = new WeakMap<EditorSelection, { section: Section, pos: number }>()

function change(view: EditorView, targets: Section[], open: boolean) {
  if (!targets.length || previewMode(view.state) === "source") return false
  const { selection } = view.state
  const effects = targets.map(section => (open ? unfoldEffect : foldEffect).of(section))
  const previous = returnTo.get(selection)
  let displaced: Section | undefined
  // Keep the cursor out of hidden Markdown. Positions outside the section
  // (including the title itself) are left alone.
  const ranges = selection.ranges.map(r => {
    if (open) {
      if (previous && targets.includes(previous.section)) return EditorSelection.cursor(previous.pos)
      return r
    }
    const section = targets.find(s => r.head > s.from && r.head < s.to)
    if (!section) return r
    if (targets.length === 1 && selection.ranges.length === 1 && r.empty) displaced = section
    return EditorSelection.cursor(section.to)
  })
  view.dispatch({ effects, selection: EditorSelection.create(ranges, selection.mainIndex) })
  if (displaced) returnTo.set(view.state.selection, { section: displaced, pos: selection.main.head })
  return true
}

function current(view: EditorView, open?: boolean) {
  const { state } = view
  const pos = state.selection.main.head
  let target: Section | undefined
  for (const [start, section] of sections(state)) {
    if (start > pos) break
    if (section.to >= pos && (!target || !closed(state, target))) target = section
  }
  if (!target) return false
  const folded = closed(state, target)
  return open != null && open !== folded ? false : change(view, [target], folded)
}

export const toggleFold: Command = view => current(view)
export const foldAll: Command = view =>
  change(view, [...sections(view.state).values()].filter(section => !closed(view.state, section)), false)

class Arrow extends WidgetType {
  constructor(readonly folded: boolean, readonly list: boolean, readonly indent: number) { super() }
  eq(other: Arrow) { return this.folded === other.folded && this.list === other.list && this.indent === other.indent }
  toDOM(view: EditorView) {
    const button = view.dom.ownerDocument.createElement("button")
    button.type = "button"
    button.className = "cm-lp-fold"
    button.setAttribute("aria-expanded", String(!this.folded))
    button.setAttribute("aria-label", (this.folded ? "Expand " : "Collapse ") + (this.list ? "list item" : "heading"))
    if (this.list) button.style.insetInlineStart = 'calc(-9px + ' + this.indent + ' * var(--cm-lp-space,1ch))'
    button.onmousedown = e => e.preventDefault()
    button.onclick = () => {
      const start = view.state.doc.lineAt(view.posAtDOM(button)).from
      const section = sections(view.state).get(start)
      if (section) change(view, [section], this.folded)
      view.focus()
    }
    return button
  }
}

function arrows(view: EditorView) {
  const { state } = view
  if (previewMode(state) === "source") return Decoration.none
  const index = sections(state)
  const ranges: Range<Decoration>[] = []
  for (const { from, to } of view.visibleRanges) {
    for (let i = state.doc.lineAt(from).number, end = state.doc.lineAt(to).number; i <= end; i++) {
      const line = state.doc.line(i)
      const section = index.get(line.from)
      if (!section || line.from < from) continue
      const folded = closed(state, section)
      const indent = countColumn(/^\s*/.exec(line.text)![0], state.tabSize)
      const widget = new Arrow(folded, !section.level, indent)
      ranges.push(Decoration.line({ class: "cm-lp-foldable" + (folded ? " cm-lp-folded" : "") }).range(line.from),
        Decoration.widget({ widget, side: -1 }).range(line.from))
    }
  }
  return Decoration.set(ranges, true)
}

// A fold occupies one visual cursor step even when it contains other folds.
// Only intercept its edges. Backspace and Delete first reveal the hidden text.
function atEdge(forward: boolean, action: "move" | "select" | "reveal"): Command {
  return view => {
    const { state } = view
    const cursor = state.selection.main
    if (view.composing || state.selection.ranges.length !== 1 || (!cursor.empty && action !== "select")) return false
    const head = cursor.head
    let edge: { from: number, to: number } | undefined
    foldedRanges(state).between(head, head, (from, to) => {
      if ((forward ? from : to) === head && (!edge || to - from > edge.to - edge.from)) edge = { from, to }
    })
    if (!edge) return false
    if (action === "reveal") view.dispatch({ effects: unfoldEffect.of(edge) })
    else {
      const pos = forward ? edge.to : edge.from
      view.dispatch({ selection: { anchor: action === "select" ? cursor.anchor : pos, head: pos },
        scrollIntoView: true, userEvent: "select" })
    }
    return true
  }
}

export const folding = [
  codeFolding({ placeholderDOM(view, unfold) {
    const button = view.dom.ownerDocument.createElement("button")
    button.type = "button"
    button.className = "cm-lp-ellipsis"
    button.textContent = "…"
    button.setAttribute("aria-label", "Expand section")
    button.onmousedown = event => event.preventDefault()
    button.onclick = event => {
      const start = view.state.doc.lineAt(view.posAtDOM(button)).from
      const section = sections(view.state).get(start)
      if (section) change(view, [section], true)
      else unfold(event)
      view.focus()
    }
    return button
  } }),
  Prec.high(foldService.of((state, from) => sections(state).get(from) ?? null)),
  EditorState.transactionExtender.of(tr => {
    const source = tr.effects.some(effect => effect.is(setPreviewMode) && effect.value === "source")
    if ((!source && !tr.docChanged) || !foldedRanges(tr.startState).size) return null
    const effects: StateEffect<unknown>[] = []
    const index = source ? null : sections(tr.state)
    foldedRanges(tr.startState).between(0, tr.startState.doc.length, (from, to) => {
      const a = tr.changes.mapPos(from, 1), b = tr.changes.mapPos(to, -1)
      const section = index?.get(tr.newDoc.lineAt(a).from)
      if (!section || section.from !== a || section.to !== b) effects.push(unfoldEffect.of({ from: a, to: b }))
    })
    return { effects }
  }),
  ViewPlugin.define(view => ({
    decorations: arrows(view),
    update(update) {
      const { state, startState } = update
      if (update.viewportChanged || update.docChanged || foldedRanges(state) !== foldedRanges(startState) ||
          syntaxTree(state) !== syntaxTree(startState) || previewMode(state) !== previewMode(startState))
        this.decorations = arrows(update.view)
    },
  }), { decorations: value => value.decorations }),
  Prec.highest(keymap.of([
    { key: "ArrowLeft", run: atEdge(false, "move"), shift: atEdge(false, "select") },
    { key: "ArrowRight", run: atEdge(true, "move"), shift: atEdge(true, "select") },
    { key: "Backspace", run: atEdge(false, "reveal") },
    { key: "Delete", run: atEdge(true, "reveal") },
  ])),
  keymap.of([
    { key: "Ctrl-Shift-[", mac: "Cmd-Alt-[", run: view => current(view, false) },
    { key: "Ctrl-Shift-]", mac: "Cmd-Alt-]", run: view => current(view, true) },
    { key: "Ctrl-Alt-[", run: foldAll },
    { key: "Ctrl-Alt-]", run: unfoldAll },
  ]),
  EditorView.baseTheme({
    ".cm-content": { paddingInlineStart: "16px" },
    ".cm-line.cm-lp-foldable": { position: "relative" },
    ".cm-lp-fold, .cm-lp-ellipsis": { background: "none", padding: "0", border: 0, font: "inherit",
      textIndent: "0", color: "var(--cm-lp-muted,#888)", cursor: "pointer" },
    ".cm-lp-fold": { position: "absolute", insetInlineStart: "-14px", top: "0", width: "20px",
      height: "1.5em", display: "grid", placeItems: "center", opacity: "0" },
    ".cm-lp-heading-line .cm-lp-fold": { top: "var(--cm-lp-heading-gap, 1em)" },
    ".cm-lp-foldable:has(.cm-lp-h1) .cm-lp-fold": { height: "2em" },
    ".cm-lp-foldable:has(.cm-lp-h2) .cm-lp-fold": { height: "1.775em" },
    ".cm-lp-foldable:has(.cm-lp-h3) .cm-lp-fold": { height: "1.625em" },
    ".cm-lp-foldable:hover .cm-lp-fold, .cm-lp-fold:focus-visible, .cm-lp-folded .cm-lp-fold": { opacity: "1" },
    ".cm-lp-fold::before": { content: "''", width: "5px", height: "5px", border: "solid currentColor",
      borderWidth: "0 1.5px 1.5px 0", transform: "translateY(-1px) rotate(45deg)" },
    ".cm-lp-folded .cm-lp-fold::before": { transform: "rotate(-45deg)" },
    ".cm-lp-folded:dir(rtl) .cm-lp-fold::before": { transform: "rotate(135deg)" },
    ".cm-lp-folded .cm-lp-bullet": { textShadow: "0 0 6px var(--cm-lp-accent,#9870ea)" },
    ".cm-lp-folded .cm-lp-fold, .cm-lp-folded .cm-lp-bullet, .cm-lp-folded .cm-lp-number": { color: "var(--cm-lp-accent,#9870ea)" },
    ".cm-lp-ellipsis": { marginInlineStart: "8px", opacity: ".75" },
    ".cm-lp-foldable:has(.cm-lp-heading) .cm-lp-ellipsis": { fontSize: "1.25em", fontWeight: "700", lineHeight: "1" },
    ".cm-lp-ellipsis:hover": { opacity: "1" },
  }),
]
