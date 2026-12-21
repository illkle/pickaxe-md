import { inside, linePrefix } from "./list-editing.js"
import { syntaxTree } from "@codemirror/language"
import type { EditorState, Line, SelectionRange } from "@codemirror/state"
import type { Command, KeyBinding } from "@codemirror/view"
import { continuationIndent, hangingTheme, indentWidth, markerWidth } from "./indent.js"
import { EditorSelection } from "@codemirror/state"
import { visualEdge } from "./direction.js"
import { Decoration, EditorView } from "@codemirror/view"
import { previewMode, previewRanges, type PreviewFeature } from "./index.js"
import { renderedLine } from "./markers.js"
import { listStart } from "./line-context.js"

// Keep the Markdown character as a text node. The browser then resolves
// clicks, drags and vertical motion on both sides of the bullet.
const bullet = Decoration.mark({ class: "cm-lp-bullet" })
const spacing = Decoration.mark({ class: "cm-lp-marker-space" })
const number = Decoration.mark({ class: "cm-lp-number" })
const hidden = Decoration.replace({ previewPrefix: true })

export const lists: PreviewFeature = {
  reveal: "never",
  theme: [hangingTheme, EditorView.baseTheme({
    ".cm-lp-bullet, .cm-lp-number": { color: "var(--cm-lp-faint, #888)" },
    ".cm-lp-marker-space": { paddingInlineStart: ".75em", fontVariantNumeric: "tabular-nums", tabSize: "var(--cm-lp-tab,2.25em)" },
    ".cm-lp-bullet": { display: "inline-flex", position: "relative", textIndent: "0", WebkitTextFillColor: "transparent" },
    ".cm-lp-bullet::after": { content: '""', position: "absolute", inset: "0", margin: "auto",
      width: ".31em", height: ".31em", borderRadius: "50%", backgroundColor: "currentColor" },
    ".cm-lp-list-line": { paddingBlock: ".075em" },
  })],
  decorateLine(line, tree, ranges, _active, state) { continuationIndent(line, tree, ranges, state.doc) },
  decorate(ref, state, ranges) {
    if (ref.name !== "ListMark") return
    const marker = ref.node
    const line = state.doc.lineAt(ref.from)
    if (ref.to >= line.to || !listStart(state.doc, marker)) return
    const prefix = line.text.slice(0, ref.from - line.from)
    ranges.push(Decoration.line({ class: "cm-lp-list-line" }).range(line.from))
    const next = marker.nextSibling
    const task = next?.name === "Task" && next.from <= line.to
    const end = task ? next.firstChild?.to ?? ref.to : ref.to
    const active = previewRanges(state).some(r => r.from <= end && r.to >= ref.from)
    const ordered = marker.parent?.parent?.name === "OrderedList"
    // Only a single space joins a checkbox to its bullet. With a
    // wider gap the bullet and task remain separate editing targets.
    const joined = task && next.from === ref.to + 1 && line.text[ref.to - line.from] === " "
    const width = line.text[ref.to - line.from] === "\t" ? "0px" : markerWidth(state.doc.sliceString(ref.from, ref.to), joined, false, active)
    ranges.push(Decoration.line({ attributes: {
      class: "cm-lp-hanging",
      style: `--cm-lp-hang:calc(${indentWidth(prefix)} + ${width})`,
    } }).range(line.from))
    if (!active && joined && !ordered) {
      ranges.push(hidden.range(ref.from, next.from))
      return
    }
    const space = /^[ \t]*/.exec(line.text.slice(ref.to - line.from))![0].length
    ranges.push(spacing.range(ref.from, ref.to + space))
    if (active) ranges.push(Decoration.mark({ class: "cm-lp-list-mark cm-lp-mark" }).range(ref.from, ref.to))
    else ranges.push((ordered ? number : bullet).range(ref.from, ref.to))
  },
}

export { listKeys } from "./list-editing.js"

function prefix(state: EditorState, line: Line) {
  const match = linePrefix(line.text)
  // A fence starting in a label uses the code block's horizontal
  // coordinate system for all lines, including its opening bullet.
  let item = !!match.marker && !inside(state, line, true)
  if (item) {
    const start = match.size + /^[ \t]*/.exec(line.text.slice(match.size))![0].length
    const node = syntaxTree(state).resolve(line.from + start, 1)
    if (node.name === "CodeMark" && node.parent?.name === "FencedCode") item = false
  }
  return { item, pos: line.from + (item ? match.size : match.lead.length) }
}

// Preserve the horizontal offset from the label across changes in indentation,
// list numbering and checkbox width. A forward selection belongs to the end
// of the previous visual line at a wrap, even when the caret would point ahead.
function vertical(down: boolean, extend: boolean, skipPreviews = false): Command {
  return view => {
    const { state } = view
    if (view.composing || previewMode(state) === "source") return false
    const ranges = state.selection.ranges.map(range => {
      if (!extend && !range.empty) return EditorSelection.cursor(down ? range.to : range.from)
      const current = state.doc.lineAt(range.head)
      const number = current.number + (down ? 1 : -1)
      if (number >= 1 && number <= state.doc.lines) {
        const row = state.doc.line(number)
        // A block following a list marker splits the visual line at its
        // opening tag. Only an earlier soft wrap should keep us on it.
        if (state.facet(renderedLine).some(test => test(state, row)) &&
            visualEdge(view, range, down).head === view.moveToLineBoundary(range, down, false).head) {
          // Ctrl-N/P on macOS uses the native visual line command. It
          // crosses rendered blocks, while an arrow enters their Markdown.
          if (skipPreviews) {
            const next = pastPreview(view, range, down)!
            return extend ? EditorSelection.range(range.anchor, next.head, next.goalColumn) : next
          }
          const pos = row.from + Math.min(range.head - current.from, row.length)
          return extend ? EditorSelection.range(range.anchor, pos) : EditorSelection.cursor(pos)
        }
      }
      let next = view.moveVertically(range, down)
      const target = state.doc.lineAt(next.head)
      if (!skipPreviews && current.number !== target.number && next.goalColumn != null) {
        const a = prefix(state, current), b = prefix(state, target)
        if (a.item || b.item) {
          const start = view.coordsAtPos(a.pos), end = view.coordsAtPos(b.pos)
          if (start && end) {
            const origin = view.contentDOM.getBoundingClientRect().left
            const distance = next.goalColumn + origin - start.left
            const reverse = view.textDirectionAt(current.from) !== view.textDirectionAt(target.from)
            const x = end.left - origin + (reverse ? -distance : distance)
            const corrected = view.moveVertically(EditorSelection.cursor(range.head, range.assoc, undefined, x), down)
            if (state.doc.lineAt(corrected.head).number === target.number) next = corrected
          }
        }
      }
      if (next.head === range.head) next = view.moveToLineBoundary(range, down)
      return extend ? EditorSelection.range(range.anchor, next.head, next.goalColumn) : next
    })
    const selection = EditorSelection.create(ranges, state.selection.mainIndex)
    if (!selection.eq(state.selection)) view.dispatch({ selection, userEvent: "select", scrollIntoView: true })
    return true
  }
}

// Cmd-Left and Cmd-Right follow Home and End even on RTL lines.
function lineEdge(end: boolean, extend: boolean): Command {
  return view => {
    if (view.composing) return false
    const { state } = view
    let wrapped = false
    const ranges = state.selection.ranges.map(range => {
      const line = state.doc.lineAt(range.head)
      const hit = view.moveToLineBoundary(range, end, true)
      let boundary = visualEdge(view, range, end, hit)
      if (boundary.head === range.head && range.head > line.from && range.head < line.to)
        boundary = view.moveToLineBoundary(range, end, false)
      const start = boundary.head
      if (start > line.from && start < line.to && start !== range.head) {
        wrapped = true
        return extend ? EditorSelection.range(range.anchor, start) : boundary
      }
      if (end) return extend ? EditorSelection.range(range.anchor, start) : boundary
      const textStart = line.from + linePrefix(line.text).size
      let head = start
      if (start < line.from) {
        // A collapsed section can retain the cursor in a hidden source
        // line. Home targets the beginning of the visible line above it.
        head = view.lineBlockAt(range.head).from
      } else if (textStart > line.from && start <= textStart) {
        head = range.head > textStart ? textStart : line.from
      }
      return extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head)
    })
    view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex),
      userEvent: wrapped ? "select.wrap" : "select.boundary", scrollIntoView: true })
    return true
  }
}

// Option-Up/Down targets the near edge of a logical line, crossing into
// the neighboring block only on a second press at the edge.
function blockEdge(down: boolean, extend: boolean): Command {
  return view => {
    if (view.composing) return false
    const { state } = view
    const edge = (pos: number) => down ? view.lineBlockAt(pos).to : view.lineBlockAt(pos).from
    const ranges = state.selection.ranges.map(r => {
      const current = edge(r.head)
      const adjacent = Math.min(state.doc.length, Math.max(0, current + (down ? 1 : -1)))
      const head = current === r.head ? edge(adjacent) : current
      return extend ? EditorSelection.range(r.anchor, head) : EditorSelection.cursor(head)
    })
    view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex), userEvent: "select", scrollIntoView: true })
    return true
  }
}

// A rule or callout can consist of several editable CM lines. For a
// visual-line command they behave like a single non-text block.
function pastPreview(view: EditorView, range: SelectionRange, down: boolean) {
  const { state } = view, { doc } = state
  const step = down ? 1 : -1
  const adjacent = doc.lineAt(range.head).number + step
  let index = adjacent
  while (index >= 1 && index <= doc.lines) {
    const row = doc.line(index)
    if (!state.facet(renderedLine).some(test => test(state, row))) break
    index += step
  }
  if (index === adjacent) return
  if (index < 1 || index > doc.lines) return EditorSelection.cursor(down ? doc.length : 0)
  const target = doc.line(index)
  const block = view.lineBlockAt(down ? target.from : target.to)
  const coords = view.coordsAtPos(range.head, range.assoc || 1)
  const distance = coords && (down ? view.documentTop + block.top - coords.bottom
    : coords.top - view.documentTop - block.bottom)
  return view.moveVertically(range, down, distance != null && distance > -1
    ? distance + view.defaultLineHeight / 2 : undefined)
}

function deleteBeforePreview(view: EditorView) {
  const { state } = view, { selection, doc } = state
  if (state.readOnly || view.composing || previewMode(state) !== "live") return false
  const targets = selection.ranges.map(range => pastPreview(view, range, true))
  if (!targets.some(Boolean)) return false

  const spans: { from: number, to: number }[] = []
  const cursors = selection.ranges.map((range, i) => {
    const from = doc.lineAt(range.from).from
    const to = doc.lineAt(Math.max(range.from, range.to - 1)).to
    const last = spans[spans.length - 1]
    if (last && last.to + 1 >= from) last.to = to
    else spans.push({ from, to })

    return targets[i] ?? view.moveVertically(range, true)
  })
  const changes = state.changes(spans.map(({ from, to }) => from
    ? { from: from - 1, to } : { from, to: Math.min(doc.length, to + 1) }))
  view.dispatch({ changes, selection: EditorSelection.create(cursors, selection.mainIndex).map(changes),
    userEvent: "delete.line", scrollIntoView: true })
  return true
}

export const listMovement: readonly KeyBinding[] = [
  { key: "Mod-d", run: deleteBeforePreview },
  { mac: "Ctrl-n", run: vertical(true, false, true), shift: vertical(true, true, true) },
  { mac: "Ctrl-p", run: vertical(false, false, true), shift: vertical(false, true, true) },
  { mac: "Alt-ArrowUp", run: blockEdge(false, false), shift: blockEdge(false, true) },
  { mac: "Alt-ArrowDown", run: blockEdge(true, false), shift: blockEdge(true, true) },
  { key: "ArrowUp", run: vertical(false, false), shift: vertical(false, true) },
  { key: "ArrowDown", run: vertical(true, false), shift: vertical(true, true) },
  { key: "Home", run: lineEdge(false, false), shift: lineEdge(false, true) },
  { key: "End", run: lineEdge(true, false), shift: lineEdge(true, true) },
  { mac: "Cmd-ArrowLeft", run: lineEdge(false, false), shift: lineEdge(false, true) },
  { mac: "Cmd-ArrowRight", run: lineEdge(true, false), shift: lineEdge(true, true) },
]
