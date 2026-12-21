import { nativeSelection } from "./dom-selection.js"
import { countColumn, EditorState, Facet, Prec, type Extension, type Line, type Range, type StateEffect } from "@codemirror/state"
import { codeFolding, ensureSyntaxTree, foldedRanges, foldEffect, foldService, syntaxTree, unfoldAll, unfoldCode, unfoldEffect } from "@codemirror/language"
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type Command } from "@codemirror/view"
import { indentWidth } from "./indent.js"
import type { Tree } from "@lezer/common"
export { unfoldAll }

export interface FoldingOptions {
  /** Allow folding headings at all six levels. Defaults to true. */
  headings?: boolean
  /** Allow folding indented text, including nested lists. Defaults to true. */
  indentation?: boolean
  /** Reveal hidden text before deleting into it. Defaults to true. */
  revealBeforeDelete?: boolean
}

const settings = Facet.define<FoldingOptions, FoldingOptions>({ combine: values => values[0] ?? {} })

interface Section {
  from: number
  to: number
  level: number
}

const cache = new WeakMap<Tree, {
  doc: EditorState["doc"]
  tabSize: number
  config: FoldingOptions
  sections: Map<number, Section>
}>()

// Heading folds include trailing blank lines. Indentation folds stop at the
// last indented non-blank line, even outside lists (e.g. footnotes and code).
function sections(state: EditorState, tree = syntaxTree(state), visible?: { first: Line, last: Line }) {
  const { doc, tabSize } = state
  const config = state.facet(settings)
  const cached = cache.get(tree)
  if (cached?.doc === doc && cached.tabSize === tabSize && cached.config === config) return cached.sections
  // An indicator only needs to know whether a fold has a body. The next
  // line can end a heading immediately. The next nonblank line determines
  // whether the last visible item has indented children.
  const startAt = visible?.first.from ?? 0, through = visible?.last.to ?? doc.length
  const headings = new Map<number, number>()
  if (config.headings !== false) tree.iterate({ from: startAt, to: Math.min(doc.length, through + 2), enter(n) {
    if (n.name === "Document" || n.name === "BlockComment") return
    const heading = /^(ATX|Setext)Heading(\d)$/.exec(n.name)
    if (!heading) return false
    const line = doc.lineAt(n.from)
    if (heading[1] === "ATX") {
      if (line.from === n.from && /^#{1,6}( |$)/.test(line.text)) headings.set(line.from, Number(heading[2]))
    } else {
      const underline = doc.lineAt(n.to)
      if (underline.number > 1 && /^(?:=+|-{2,})\s*$/.test(underline.text))
        headings.set(doc.line(underline.number - 1).from, Number(heading[2]))
    }
    return false
  } })

  const result = new Map<number, Section>()
  const parents: Section[] = []
  const indents: { width: number, section: Section }[] = []
  let previous: { width: number, from: number, to: number } | undefined
  let from = startAt
  for (const text of doc.iterLines(visible?.first.number)) {
    const start = from, to = start + text.length
    from = to + 1
    const first = text.search(/\S/)
    if (first < 0) continue
    const width = config.indentation === false ? 0 : countColumn(text.slice(0, first), tabSize)
    if (previous && config.indentation !== false) {
      while (indents.length && indents.at(-1)!.width >= width) indents.pop()!.section.to = previous.to
      if (width > previous.width && !result.has(previous.from)) {
        const section = { from: previous.to, to, level: 0 }
        indents.push({ width: previous.width, section })
        result.set(previous.from, section)
      }
    }
    previous = { width, from: start, to }
    const level = headings.get(start)
    if (level) {
      while (parents.length && parents.at(-1)!.level >= level) parents.pop()!.to = start - 1
      const section = { from: to, to: doc.length, level }
      parents.push(section)
      result.set(start, section)
    }
    if (start > through) break
  }
  if (previous) for (const entry of indents) entry.section.to = previous.to
  for (const [pos, section] of result) if (section.to <= section.from) result.delete(pos)
  if (!visible) cache.set(tree, { doc, tabSize, config, sections: result })
  return result
}

// CodeMirror initially parses only the first part of a long note. An
// unfinished heading stack cannot tell us where a section ends. Finish
// that parse for explicit fold commands, never on every viewport update.
// Reuse the editor's parser so fenced code and custom blocks stay opaque.
function allSections(state: EditorState) {
  const tree = syntaxTree(state)
  if (tree.length >= state.doc.length || state.facet(settings).headings === false) return sections(state, tree)
  return sections(state, ensureSyntaxTree(state, state.doc.length, Infinity) ?? tree)
}

function sectionAt(state: EditorState, from: number) {
  const tree = syntaxTree(state)
  const section = sections(state, tree).get(from)
  // An indentation fold or a heading closed by a parsed sibling already
  // has an exact endpoint. Neither needs to parse the rest of the note.
  if (tree.length < state.doc.length && (from >= tree.length || section?.level && section.to >= tree.length))
    return allSections(state).get(from)
  return section
}

// After an edit, a mapped fold can remain attached to a line whose
// original heading or list prefix has changed. Always allow reopening it.
function foldAt(state: EditorState, line: Line) {
  let fold: Section | undefined
  foldedRanges(state).between(line.from, line.to, (from, to) => {
    if (from >= line.from && (!fold || from < fold.from)) fold = { from, to, level: 0 }
  })
  return fold
}

function closed(state: EditorState, section: Section) {
  let found = false
  foldedRanges(state).between(section.from, section.from, from => {
    if (from === section.from) found = true
  })
  return found
}

// Folding is a view operation. Leaving the selection untouched lets
// CodeMirror display the caret beside the ellipsis and restore both ends
// of a selection when the hidden Markdown is revealed.
function change(view: EditorView, targets: Section[], open: boolean) {
  if (!targets.length) return false
  view.dispatch({ effects: targets.map(section => (open ? unfoldEffect : foldEffect).of(section)) })
  return true
}

/** Toggle the visible line at each selection head. A cursor in the body
 * of an open section can use foldMore to collapse an enclosing level. */
export const toggleFold: Command = view => {
  if (unfoldCode(view)) return true
  for (const range of view.state.selection.ranges) {
    const section = sectionAt(view.state, view.lineBlockAt(range.head).from)
    if (section) return change(view, [section], false)
  }
  return false
}

function step(view: EditorView, open: boolean) {
  const { state } = view
  const index = allSections(state)
  const targets = new Set<Section>()
  for (const range of state.selection.ranges) {
    const end = state.doc.lineAt(range.to).to
    let candidate: Section | undefined
    for (const section of index.values()) {
      if (section.from > end) break
      if (section.to < range.from || closed(state, section) !== open) continue
      candidate = section
      if (open) break
    }
    if (candidate) targets.add(candidate)
  }
  return change(view, [...targets], open)
}

export const foldMore: Command = view => step(view, false)
export const foldLess: Command = view => step(view, true)
export const foldAll: Command = view =>
  change(view, [...allSections(view.state).values()].filter(section => !closed(view.state, section)), false)

class Arrow extends WidgetType {
  constructor(readonly folded: boolean, readonly kind: string, readonly indent: string) { super() }
  eq(other: Arrow) { return this.folded === other.folded && this.kind === other.kind && this.indent === other.indent }
  toDOM(view: EditorView) {
    const button = view.dom.ownerDocument.createElement("button")
    button.type = "button"
    button.className = "cm-lp-fold"
    button.setAttribute("aria-expanded", String(!this.folded))
    button.setAttribute("aria-label", (this.folded ? "Expand " : "Collapse ") + this.kind)
    if (this.indent) button.style.setProperty("--cm-lp-fold-indent", this.indent)
    button.onmousedown = e => e.preventDefault()
    button.onclick = event => {
      // Pointer folds preserve the current focus. Moving focus to the
      // note would route the next keystroke into a hidden cell or take
      // it away from a host input. Keyboard activation removes the
      // focused button, so return focus to the editor in that case.
      event.preventDefault()
      const focused = view.root.activeElement === button
      const line = view.state.doc.lineAt(view.posAtDOM(button))
      const section = this.folded ? foldAt(view.state, line) : sectionAt(view.state, line.from)
      if (section) change(view, [section], this.folded)
      if (focused) view.focus()
    }
    // Anchor the widget in normal flow. The absolute button can be
    // wider than a character, but its hit area isn't a caret stop.
    const anchor = button.ownerDocument.createElement("span")
    anchor.append(button)
    return anchor
  }
}

function arrows(view: EditorView) {
  const { state } = view
  const tree = syntaxTree(state), ranges: Range<Decoration>[] = []
  for (const { from, to } of view.visibleRanges) {
    const first = state.doc.lineAt(from), last = state.doc.lineAt(to)
    const index = sections(state, tree, { first, last })
    for (let i = first.number; i <= last.number; i++) {
      const line = state.doc.line(i)
      if (line.from < from) continue
      const folded = foldAt(state, line)
      const section = index.get(line.from) ?? folded
      if (!section) continue
      const indent = /^\s+/.exec(line.text)?.[0]
      const kind = section.level ? "heading" : /^\s*(?:[-*+]|\d+[.)])\s/.test(line.text) ? "list item" : "section"
      const widget = new Arrow(!!folded, kind, indent ? indentWidth(indent) : "")
      ranges.push(Decoration.line({ class: "cm-lp-foldable" + (folded ? " cm-lp-folded" : "") }).range(line.from),
        // A widget at column zero would intercept the preceding side of
        // the cursor when moving up from an indented row.
        Decoration.widget({ widget, side: -1 }).range(line.from + (indent?.length ?? 0)))
    }
  }
  return Decoration.set(ranges, true)
}

// A destructive key aimed into a fold first shows what it would remove.
// Explicitly selecting the entire fold still allows replacing it in one step.
function revealBeforeDelete(forward: boolean): Command {
  return view => {
    const { state } = view
    if (view.composing || !foldedRanges(state).size) return false
    const effects: StateEffect<unknown>[] = []
    for (const range of state.selection.ranges) {
      foldedRanges(state).between(range.from, range.to, (from, to) => {
        if (range.empty ? range.head !== (forward ? to : from)
          : (range.from > from && range.from < to) || (range.to > from && range.to < to))
          effects.push(unfoldEffect.of({ from, to }))
      })
    }
    if (!effects.length) return false
    view.dispatch({ effects })
    return true
  }
}

const backward = revealBeforeDelete(false), forward = revealBeforeDelete(true)

// Some deletion shortcuts (e.g. Control-Backspace and Shift-Delete on
// macOS) reach contenteditable without going through a CM key binding.
function nativeDelete(event: InputEvent, view: EditorView) {
  const { state } = view
  if (!event.cancelable || event.isComposing || view.composing || state.readOnly ||
      !/^delete(?:Content|Word|SoftLine|HardLine)(?:Backward|Forward)$/.test(event.inputType)) return false
  const folds = foldedRanges(state)
  if (!folds.size) return false
  const back = event.inputType.endsWith("Backward")
  if (state.facet(settings).revealBeforeDelete !== false && (back ? backward : forward)(view)) return true
  const { main, ranges } = state.selection
  if (ranges.length > 1) return false
  let outer: { from: number, to: number } | undefined
  folds.between(main.from, main.from, (from, to) => {
    if (!outer || from < outer.from) outer = { from, to }
  })
  if (!outer) return false
  const { from, to } = outer
  // The caret can still point into the body after a collapse. Deleting
  // the ellipsis removes exactly that body. A DOM diff could instead
  // consume the following newline and put the caret in the next title.
  if ((event.inputType === "deleteContentBackward" || event.inputType === "deleteWordBackward") &&
      main.to > from && main.to <= to) {
    view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: "delete.backward", scrollIntoView: true })
    return true
  }
  if (main.from !== to) return false
  // At the end of a fold both sides of CM's trailing widget buffer map
  // to the same Markdown offset. Chrome joins the next line on deletion
  // from the far side. Put the native endpoint right beside the ellipsis.
  const selection = nativeSelection(view.dom)
  if (!selection?.anchorNode || !selection.focusNode) return false
  const offset = (node: Node, pos: number) => {
    const marker = node.childNodes[pos - 2] as Element | undefined
    return marker?.classList?.contains("cm-lp-ellipsis") && view.contentDOM.contains(marker) &&
      view.posAtDOM(node, pos - 1) === to ? pos - 1 : pos
  }
  const anchor = offset(selection.anchorNode, selection.anchorOffset)
  const head = offset(selection.focusNode, selection.focusOffset)
  if (anchor !== selection.anchorOffset || head !== selection.focusOffset)
    selection.setBaseAndExtent(selection.anchorNode, anchor, selection.focusNode, head)
  return false
}

const baseFolding = [
  EditorView.domEventHandlers({ beforeinput: nativeDelete }),
  codeFolding({ placeholderDOM(view, unfold) {
    const button = view.dom.ownerDocument.createElement("button")
    button.type = "button"
    button.className = "cm-lp-ellipsis"
    button.textContent = "…"
    button.setAttribute("aria-label", "Expand section")
    button.onmousedown = event => event.preventDefault()
    button.onclick = event => {
      unfold(event)
      view.focus()
    }
    return button
  } }),
  Prec.high(foldService.of((state, from) => sectionAt(state, from) ?? null)),
  // A normal edit can touch a fold even when the final selection lands
  // outside it. Use a filter so history and unfiltered host transactions
  // can restore an edited title without unfolding its mapped section.
  EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || !foldedRanges(tr.startState).size) return tr
    const effects: StateEffect<unknown>[] = []
    const mapped = foldedRanges(tr.startState).map(tr.changes)
    tr.changes.iterChangedRanges((before, _end, start) => {
      // Earlier changes in a multi-range edit can move this boundary.
      // Compare both positions against the resulting fold.
      mapped.between(Math.min(before, start), start, (from, to) => {
        if (to >= before) effects.push(unfoldEffect.of({ from, to }))
      })
    })
    return effects.length ? [tr, { effects, sequential: true }] : tr
  }),
  ViewPlugin.define(view => ({
    decorations: arrows(view),
    update(update) {
      const { state, startState } = update
      if (update.viewportChanged || update.docChanged || state.tabSize !== startState.tabSize ||
          state.facet(settings) !== startState.facet(settings) || foldedRanges(state) !== foldedRanges(startState) ||
          syntaxTree(state) !== syntaxTree(startState))
        this.decorations = arrows(update.view)
    },
  }), { decorations: value => value.decorations }),
  EditorView.atomicRanges.of(view => foldedRanges(view.state)),
  keymap.of([
    { key: "Ctrl-Shift-[", mac: "Cmd-Alt-[", run: foldMore },
    { key: "Ctrl-Shift-]", mac: "Cmd-Alt-]", run: foldLess },
    { key: "Ctrl-Alt-[", run: foldAll },
    { key: "Ctrl-Alt-]", run: unfoldAll },
  ]),
  EditorView.baseTheme({
    ".cm-content": { paddingInlineStart: "16px" },
    ".cm-line.cm-lp-foldable": { position: "relative" },
    ".cm-lp-fold, .cm-lp-ellipsis": { background: "none", padding: "0", border: 0, font: "inherit",
      textIndent: "0", color: "var(--cm-lp-faint,#888)", cursor: "pointer" },
    ".cm-lp-fold": { position: "absolute", insetInlineStart: "calc(-9px + var(--cm-lp-fold-indent,0px))",
      top: "0", width: "15px", height: "1.5em", display: "grid", alignItems: "center", opacity: "0" },
    ".cm-lp-raw-item .cm-lp-fold, .cm-lp-list-line .cm-lp-fold": {
      top: ".075em",
    },
    ".cm-lp-list-continuation:has(.cm-lp-partial-indent) .cm-lp-fold": { marginInlineStart: "1em" },
    ".cm-lp-list-line .cm-lp-fold": { width: "calc(10px + 1.3em)", marginInlineStart: "5px" },
    ".cm-lp-list-line:has(.cm-lp-task) .cm-lp-fold": { width: "10px" },
    ".cm-lp-heading-line .cm-lp-fold": { top: "var(--cm-lp-heading-gap, 1em)" },
    ".cm-lp-foldable:has(.cm-lp-h1) .cm-lp-fold": { height: "1.942em" },
    ".cm-lp-foldable:has(.cm-lp-h2) .cm-lp-fold": { height: "1.754em" },
    ".cm-lp-foldable:has(.cm-lp-h3) .cm-lp-fold": { height: "1.713em" },
    ".cm-lp-foldable:has(.cm-lp-h4) .cm-lp-fold": { height: "1.663em" },
    ".cm-lp-foldable:has(.cm-lp-h5) .cm-lp-fold": { height: "1.614em" },
    ".cm-lp-foldable:hover .cm-lp-fold, .cm-lp-fold:focus-visible, .cm-lp-folded .cm-lp-fold": { opacity: "1" },
    ".cm-lp-fold::before": { content: "''", marginInlineStart: "2px", justifySelf: "start", width: "5px", height: "5px", border: "solid currentColor",
      borderWidth: "0 2px 2px 0", transform: "translateY(-1px) rotate(45deg)" },
    ".cm-lp-folded .cm-lp-fold::before": { transform: "rotate(-45deg)" },
    ".cm-lp-folded:dir(rtl) .cm-lp-fold::before": { transform: "rotate(135deg)" },
    ".cm-lp-folded .cm-lp-bullet::after": { boxShadow: "0 0 0 4px color-mix(in srgb, currentColor 12%, transparent)" },
    ".cm-lp-folded .cm-lp-bullet, .cm-lp-folded .cm-lp-number": { color: "var(--cm-lp-accent,#9870ea)" },
    ".cm-lp-ellipsis": { marginInline: "7px 1px", paddingInline: "1px" },
    ".cm-lp-fold:hover, .cm-lp-ellipsis:hover": { color: "var(--cm-lp-muted,#888)" },
  }),
]

export function createFolding(options: FoldingOptions = {}): Extension {
  const guard = options.revealBeforeDelete === false ? [] : Prec.highest(keymap.of([
    ...["", "Alt-", "Mod-"].flatMap(prefix => [
      { key: prefix + "Backspace", run: backward, shift: backward },
      { key: prefix + "Delete", run: forward, shift: forward },
    ]),
    { mac: "Ctrl-h", run: backward },
    { mac: "Ctrl-Alt-h", run: backward },
    { mac: "Ctrl-d", run: forward },
    { mac: "Ctrl-k", run: forward },
  ]))
  return [settings.of(options), baseFolding, guard]
}

export const folding = createFolding()
