import { Facet, type EditorState, type Line, type Range } from "@codemirror/state"
import { Decoration, EditorView } from "@codemirror/view"
import type { SyntaxNodeRef } from "@lezer/common"
import { literalRanges, previewSelection } from "./index.js"

// An optional renderer can occupy a whole line (or hide several lines).
// The first vertical step into it uses Markdown columns, before the
// renderer disappears and ordinary screen coordinates are available.
export const renderedLine = Facet.define<(state: EditorState, line: Line) => boolean>()

// A single enclosing span is the unit of disclosure. Adjacent spans still
// have independent markers, including when there are several carets.
const span = /^(StrongEmphasis|Emphasis|Strikethrough|Highlight|InlineCode|OpenStrong|OpenItalic|OpenBoth|OpenHighlight|OpenStrike|Link|InlineNote)$/
export function touchesInline(node: SyntaxNodeRef, state: EditorState, at = node.from) {
  let outer = node.node
  while (outer.parent && span.test(outer.parent.name)) outer = outer.parent
  const line = state.doc.lineAt(at)
  let from = Math.max(line.from, outer.from)
  if (from > line.from && outer.parent?.parent?.name === "ListItem" &&
      /^\s*\d+[.)] $/.test(line.text.slice(0, from - line.from))) from = line.from
  let to = Math.min(line.to, outer.to)
  // Embedded HTML has its own editing surface. Its edges split the
  // surrounding formatting into independently revealed pieces.
  for (const set of state.facet(literalRanges)) {
    set.between(from, to, (a, b) => {
      if (b <= at) from = Math.max(from, b)
      else if (a >= at) to = Math.min(to, a)
    })
  }
  return previewSelection(state).ranges.some(r => r.from <= to && r.to >= from)
}

export function conceal(ranges: Range<Decoration>[], from: number, start: number, end: number, to: number) {
  const hidden = Decoration.replace({ previewPair: { from, start, end, to } })
  if (from < start) ranges.push(hidden.range(from, start))
  if (end < to) ranges.push(hidden.range(end, to))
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

export function linkGestures(resolve: LinkResolver) {
  return [linkResolvers.of(resolve), EditorView.domEventHandlers({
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
      const selection = view.dom.ownerDocument.getSelection()
      const target = event.target as Element
      if (selection && !selection.isCollapsed && (target.contains(selection.anchorNode) || target.contains(selection.focusNode))) return false
      link.activate()
      return true
    },
  })]
}

export function externalDestination(text: string, auto: boolean) {
  const value = text.replace(/^<(.+)>$/, (_, url: string) => url.replace(/ /g, "%20")).replace(/\\([()])/g, "$1")
  if (/^(?:https?:\/\/|mailto:)\S+$/i.test(value)) return value
  if (auto && /^www\./i.test(value)) return "https://" + value
  if (auto && /^[^\s:@]+@[^\s:@]+$/.test(value)) return "mailto:" + value
  return null
}
