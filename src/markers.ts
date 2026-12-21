import { nativeSelection } from "./dom-selection.js"
import { Facet, StateField, type EditorState, type Line, type Range } from "@codemirror/state"
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view"
import type { SyntaxNode, SyntaxNodeRef, Tree } from "@lezer/common"
import { syntaxTree } from "@codemirror/language"
import { literalRanges, previewRanges } from "./index.js"

// An optional renderer can occupy a whole line (or hide several lines).
// The first vertical step into it uses Markdown columns, before the
// renderer disappears and ordinary screen coordinates are available.
export const renderedLine = Facet.define<(state: EditorState, line: Line) => boolean>()

// Optional code renderers can provide syntax stops using their installed
// language and highlighter. Core navigation needs only Markdown offsets.
export type CodeTokenizer = (state: EditorState, block: SyntaxNode, edge: (pos: number) => void) => void
export const codeTokenEdges = Facet.define<CodeTokenizer>()

// Context menus use the same host policy as a link click. Returning a
// callback indicates the target is actionable without opening anything.
export const linkOpeners = Facet.define<(view: EditorView, kind: "internal" | "external", value: string) =>
  ((event: MouseEvent) => void) | undefined>()

// During the first pointer measurement the embedded editor must still
// show its rendered labels, including at the default offset zero.
export const measuringInline = StateField.define<boolean>({
  create: () => true,
  update: (value, tr) => value && !tr.selection && !tr.docChanged,
})

// A continuous run of formatted tokens reveals together. Whitespace,
// unformatted text and embedded blocks separate independent runs.
const span = /^(StrongEmphasis|FormattingRun|Emphasis|Strikethrough|Highlight|InlineCode|OpenStrong|OpenItalic|OpenHighlight|OpenStrike|Link|OpenLink|WikiLink|InlineNote|OpenInlineNote|NoteLabel|NoteRef|URL|Autolink)$/
interface InlineRun {
  from: number
  to: number
  gaps?: { from: number, to: number }[]
}
// The inline feature can continue a style into another block. Nested
// links and inline styles share its reveal boundary when installed.
export const outerSpans = Facet.define<(state: EditorState, block: SyntaxNode) => readonly InlineRun[]>()
const neighbors = new WeakMap<Tree, Map<number, InlineRun>>()
function inlineRun(state: EditorState, node: SyntaxNode) {
  const tree = syntaxTree(state)
  let index = neighbors.get(tree)
  if (!index) neighbors.set(tree, index = new Map())
  const cached = index.get(node.from)
  if (cached) return cached
  let first = node, last = node
  for (let prev = first.prevSibling; prev && prev.to === first.from && span.test(prev.name); prev = first.prevSibling)
    first = prev
  for (let next = last.nextSibling; next && next.from === last.to && span.test(next.name); next = last.nextSibling)
    last = next
  const run: InlineRun = { from: first.from, to: last.to }
  for (let part: SyntaxNode | null = first; part && part.from < run.to; part = part.nextSibling) {
    index.set(part.from, run)
    // The # shares the italic marker on its left. The upright tag
    // body separates that run from the italic text on the right.
    if (part.name === "Emphasis" || part.name === "OpenItalic") {
      for (const tag of part.getChildren("Hashtag"))
        (run.gaps ??= []).push({ from: tag.from + 1, to: tag.to })
    }
  }
  return run
}

export function touchesInline(node: SyntaxNodeRef, state: EditorState, at = node.from) {
  if (state.field(measuringInline, false)) return false
  let outer = node.node
  while (outer.parent && span.test(outer.parent.name)) outer = outer.parent
  const line = state.doc.lineAt(at)
  const run = inlineRun(state, outer)
  let from = run.from, to = run.to
  if (outer.parent) {
    for (const get of state.facet(outerSpans)) for (const parent of get(state, outer.parent)) {
      if (parent.from <= from && to <= parent.to) {
        from = parent.from
        to = parent.to
      }
    }
  }
  if (from < line.from) {
    from = line.from + /^[ \t]*/.exec(line.text)![0].length
    // Inside a continuing quote, the marker and intervening spaces
    // belong to the container, outside the active formatting span.
    if (line.text[from - line.from] === ">" && syntaxTree(state).resolve(from, 1).name === "QuoteMark")
      from = line.from + /^[ \t>]+/.exec(line.text)![0].length
  }
  // Numbered labels reveal the first formatted run from the number
  // itself, including its whole separator but excluding any indentation.
  if (from > line.from && outer.parent?.parent?.name === "ListItem") {
    const marker = outer.parent.parent.getChild("ListMark")
    if (marker && marker.from >= line.from && /^\d+[.)][ \t]+$/.test(line.text.slice(marker.from - line.from, from - line.from)))
      from = marker.from
  }
  to = Math.min(line.to, to)
  if (run.gaps) {
    let low = 0, high = run.gaps.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (run.gaps[mid].to <= at) low = mid + 1
      else high = mid
    }
    if (low) from = Math.max(from, run.gaps[low - 1].to)
    if (low < run.gaps.length) to = Math.min(to, run.gaps[low].from)
  }
  return touchesRun(state, from, to, at)
}
export function touchesRun(state: EditorState, from: number, to: number, at: number) {
  // Embedded HTML has its own editing surface. Its edges split the
  // surrounding formatting into independently revealed pieces.
  for (const set of state.facet(literalRanges)) {
    set.between(from, to, (a, b) => {
      if (b <= at) from = Math.max(from, b)
      else if (a >= at) to = Math.min(to, a)
    })
  }
  return previewRanges(state).some(r => r.from <= to && r.to >= from)
}

export function conceal(ranges: Range<Decoration>[], from: number, start: number, end: number, to: number) {
  const hidden = Decoration.replace({ previewPair: { from, start, end, to } })
  if (from < start) ranges.push(hidden.range(from, start))
  if (end < to) ranges.push(hidden.range(end, to))
}

export const linkText = EditorView.baseTheme({
  ".cm-lp-destination": { color: "var(--cm-lp-accent,#9870ea)", textDecoration: "underline", wordBreak: "break-all" },
  ".cm-lp-destination.cm-lp-mark": { color: "var(--cm-lp-faint,#888)" },
  ".cm-lp-link-label": { color: "var(--cm-lp-accent,#9870ea)", wordBreak: "break-word" },
})

// Paths wrap at any character, including while editing a long data URL.
// Labels still wrap at word boundaries. Distinguish the brackets from both.
export function revealLink(ref: SyntaxNodeRef, ranges: Range<Decoration>[]) {
  const marker = Decoration.mark({ class: "cm-lp-mark" })
  const label = Decoration.mark({ class: "cm-lp-link-label" })
  const destination = Decoration.mark({ class: "cm-lp-destination" })
  if (ref.name === "WikiLink" || ref.name === "ImageEmbed") {
    const start = ref.from + (ref.name === "WikiLink" ? 2 : 3)
    ranges.push(marker.range(ref.from, start), label.range(start, ref.to - 2), marker.range(ref.to - 2, ref.to))
    return
  }
  const [left, right] = ref.node.getChildren("LinkMark")
  if (!left || !right) return
  ranges.push(marker.range(ref.from, left.to), marker.range(right.from, right.to))
  if (left.to < right.from && ref.name === "Image") ranges.push(label.range(left.to, right.from))
  if (ref.to <= right.to) return
  const url = ref.node.getChild("URL") ?? ref.node.getChild("LinkLabel")
  if (!url) {
    ranges.push(Decoration.mark({ class: "cm-lp-destination cm-lp-mark" }).range(right.to, ref.to))
    return
  }
  const trim = Number(url.name === "LinkLabel")
  const from = url.from + trim, to = ref.node.getChild("LinkTitle")?.to ?? url.to - trim
  ranges.push(destination.range(right.to, ref.to))
  if (from > right.to) ranges.push(marker.range(right.to, from))
  if (to < ref.to) ranges.push(marker.range(to, ref.to))
}

// Rendered links keep the caret in place until the click completes. A
// plain click on revealed markup is an edit. Shift and Alt remain available
// for extending a selection and adding cursors.
type LinkResolver = (view: EditorView, event: MouseEvent, force: boolean) =>
  { activate: () => void, placeCaret?: boolean } | undefined
const linkResolvers = Facet.define<LinkResolver>()

// Widgets sit outside CodeMirror's event routing. Reuse the host's link
// policy when a rendered cell contains a link, without importing a preset.
export function activateLink(view: EditorView, event: MouseEvent) {
  if (event.defaultPrevented || event.shiftKey || event.altKey || !(event.target as Element).closest("[data-lp-target],[data-lp-url],[data-lp-tag]")) return false
  for (const resolve of view.state.facet(linkResolvers)) {
    const link = resolve(view, event, false)
    if (!link) continue
    event.preventDefault()
    link.activate()
    return true
  }
  return false
}

export const dragTargets = Facet.define<"internal" | "external">()
export const referenceType = "text/x-pickaxe-md-reference"

// Preserve native dragging of a rendered destination. CodeMirror's
// default dragstart copies the current editor selection, which may be
// unrelated to the link and must never be moved as part of this gesture.
const linkDrag = ViewPlugin.fromClass(class {
  readonly controller: AbortController
  constructor(view: EditorView) {
    const win = view.dom.ownerDocument.defaultView!
    this.controller = new win.AbortController()
    const options = { capture: true, signal: this.controller.signal }
    function target(event: MouseEvent) {
      const node = (event.target as Element).closest<HTMLElement>("[draggable=true][data-lp-url],[draggable=true][data-lp-target]")
      return node?.closest(".cm-editor") === view.dom ? node : null
    }
    view.contentDOM.addEventListener("mousedown", event => {
      if (event.button || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || view.composing) return
      const link = target(event)
      if (!link) return
      // An editable descendant starts a native text selection before Chrome
      // sees the drag. Make just the pressed label a drag handle for now.
      link.contentEditable = "false"
      event.stopPropagation()
      const pressed = new win.AbortController()
      const release = () => {
        pressed.abort()
        link.removeAttribute("contenteditable")
        this.controller.signal.removeEventListener("abort", release)
      }
      this.controller.signal.addEventListener("abort", release)
      for (const type of ["mouseup", "dragend", "blur"])
        win.addEventListener(type, release, { signal: pressed.signal, capture: type !== "blur" })
    }, options)
    view.contentDOM.addEventListener("dragstart", event => {
      const link = target(event), data = event.dataTransfer
      if (!link || !data || event.defaultPrevented) return
      const reference = link.dataset.lpTarget
      let text = reference ?? link.dataset.lpUrl!
      if (!reference) {
        try { text = new URL(text).href } catch { /* Leave unusual spellings as text. */ }
      }
      event.stopPropagation()
      data.effectAllowed = "copyLink"
      data.setData("text/plain", text)
      if (!reference && /^(?:https?:|mailto:)/i.test(text)) data.setData("text/uri-list", text)
      if (reference) data.setData(referenceType, reference)
      else if (link.hasAttribute("data-lp-drag-label")) {
        // A rendered cell offers its external link as HTML for rich drops.
        // Build a fresh anchor, without copying arbitrary DOM attributes.
        const anchor = link.ownerDocument.createElement("a")
        anchor.href = text
        anchor.textContent = link.textContent
        data.setData("text/html", anchor.outerHTML)
      }
    }, options)
  }
  destroy() { this.controller.abort() }
})

export function linkGestures(resolve: LinkResolver) {
  return [linkDrag, linkResolvers.of(resolve), EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button > 1 || view.composing) return false
      const force = event.button === 1 || event.metaKey || event.ctrlKey
      if (!force && (event.altKey || event.shiftKey)) return false
      const link = resolve(view, event, force)
      if (!link) return false
      if (force) link.activate()
      return force || !link.placeCaret
    },
    click(event, view) {
      if (event.button || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey || view.composing) return false
      const link = resolve(view, event, false)
      if (!link) return false
      const selection = nativeSelection(view.dom)
      const target = event.target as Element
      if (selection && !selection.isCollapsed && (target.contains(selection.anchorNode) || target.contains(selection.focusNode))) return false
      link.activate()
      return true
    },
  })]
}

export function externalDestination(text: string, kind: "link" | "auto" | "definition") {
  const value = text.replace(/^<(.+)>$/, (_, url: string) => url.replace(/ /g, "%20")).replace(/\\([()])/g, "$1")
  if (/^(?:https?:\/\/|mailto:)\S+$/i.test(value)) return value
  if (kind === "link") return null
  if (/^www\.[^./\s][^\s]+$/i.test(value)) return "https://" + value
  // A definition can hold a relative filename containing @. Only an
  // explicit <address> or mailto: makes it a mail destination there.
  if ((kind !== "definition" || text.startsWith("<")) &&
      /^[^\s:@]+@[^\s:@.][^\s:@]*\.[a-z]{2,}$/i.test(value)) return "mailto:" + value
  return null
}
