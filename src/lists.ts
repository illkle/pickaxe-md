import { inside, linePrefix } from "./list-editing.js"
import type { EditorState, Line } from "@codemirror/state"
import type { Command, KeyBinding } from "@codemirror/view"
import { continuationIndent, hangingTheme, indentWidth, markerWidth } from "./indent.js"
import { EditorSelection } from "@codemirror/state"
import { visualEdge } from "./direction.js"
import { Decoration, Direction, EditorView, WidgetType } from "@codemirror/view"
import { previewMode, previewSelection, type PreviewFeature } from "./index.js"
import { renderedLine } from "./markers.js"

class Bullet extends WidgetType {
  constructor(readonly plus: boolean) { super() }
  eq(other: Bullet) { return this.plus === other.plus }
  toDOM(view: EditorView) {
    const bullet = view.dom.ownerDocument.createElement("span")
    bullet.className = this.plus ? "cm-lp-bullet cm-lp-bullet-plus" : "cm-lp-bullet"
    bullet.textContent = "•"
    return bullet
  }

  ignoreEvent() {
    return false
  }
}

const bullet = Decoration.replace({ widget: new Bullet(false) })
const plus = Decoration.replace({ widget: new Bullet(true) })
const number = Decoration.mark({ class: "cm-lp-number" })
const hidden = Decoration.replace({ previewPrefix: true })

export const lists: PreviewFeature = {
  reveal: "never",
  theme: [hangingTheme, EditorView.baseTheme({
    ".cm-lp-bullet, .cm-lp-number": { color: "var(--cm-lp-muted, #888)" },
    ".cm-lp-list-mark, .cm-lp-bullet, .cm-lp-number": { marginInlineStart: ".75em", fontVariantNumeric: "tabular-nums" },
    ".cm-lp-bullet": { display: "inline-block", position: "relative", width: ".45em",
      textAlign: "center", textIndent: "0", lineHeight: "1", WebkitTextFillColor: "transparent" },
    ".cm-lp-bullet-plus": { width: ".61em" },
    ".cm-lp-bullet::after": { content: '""', position: "absolute", inset: "0", margin: "auto",
      width: ".31em", height: ".31em", borderRadius: "50%", backgroundColor: "currentColor" },
    ".cm-lp-list-line": { paddingBlock: ".075em" },
  })],
  decorateLine(line, tree, ranges) { continuationIndent(line, tree, ranges) },
  decorate(ref, state, ranges) {
    if (ref.name !== "ListMark") return
    const marker = ref.node
    const line = state.doc.lineAt(ref.from)
    if (ref.to >= line.to) return
    const prefix = line.text.slice(0, ref.from - line.from)
    if (prefix.includes(">")) return
    ranges.push(Decoration.line({ class: "cm-lp-list-line" }).range(line.from))
    const next = marker.nextSibling
    const task = next?.name === "Task" && next.from <= line.to
    const end = task ? next.firstChild?.to ?? ref.to : ref.to
    const active = previewSelection(state).ranges.some(r => r.from <= end && r.to >= ref.from)
    const ordered = marker.parent?.parent?.name === "OrderedList"
    if (!prefix.trim()) {
      const width = markerWidth(state.doc.sliceString(ref.from, ref.to), task, false, active)
      ranges.push(Decoration.line({ attributes: {
        class: "cm-lp-hanging",
        style: `--cm-lp-hang:calc(${indentWidth(prefix)} + ${width})`,
      } }).range(line.from))
    }
    if (active) {
      ranges.push(Decoration.mark({ class: "cm-lp-list-mark cm-lp-mark" }).range(ref.from, ref.to))
      return
    }
    if (ordered) {
      ranges.push(number.range(ref.from, ref.to))
      return
    }
    // A task already has a visible marker. Keep its original indentation.
    if (task) {
      ranges.push(hidden.range(ref.from, next.from))
    } else {
      ranges.push((line.text[ref.from - line.from] === "+" ? plus : bullet).range(ref.from, ref.to))
    }
  },
}

export { listKeys } from "./list-editing.js"

function prefix(state: EditorState, line: Line) {
  const match = linePrefix(line.text)
  const item = !!match.marker && !inside(state, line, true)
  return { item, pos: line.from + (item ? match.size : match.lead.length) }
}

// Preserve the horizontal offset from the label across changes in indentation,
// list numbering and checkbox width. A forward selection belongs to the end
// of the previous visual line at a wrap, even when the caret would point ahead.
function vertical(down: boolean, extend: boolean): Command {
  return view => {
    const { state } = view
    if (view.composing || previewMode(state) === "source") return false
    const ranges = state.selection.ranges.map(range => {
      if (!extend && !range.empty) return EditorSelection.cursor(down ? range.to : range.from)
      const current = state.doc.lineAt(range.head)
      const number = current.number + (down ? 1 : -1)
      if (number >= 1 && number <= state.doc.lines) {
        const row = state.doc.line(number)
        if (state.facet(renderedLine).some(test => test(state, row)) &&
            visualEdge(view, range, down).head === (down ? current.to : current.from)) {
          const pos = row.from + Math.min(range.head - current.from, row.length)
          return extend ? EditorSelection.range(range.anchor, pos) : EditorSelection.cursor(pos)
        }
      }
      let next = view.moveVertically(range, down)
      const target = state.doc.lineAt(next.head)
      if (current.number !== target.number && next.goalColumn != null) {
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

function lineEdge(end: boolean, extend: boolean, physical = false): Command {
  return view => {
    if (view.composing) return false
    const { state } = view
    let adjusted = false, wrapped = false
    const ranges = state.selection.ranges.map(range => {
      const line = state.doc.lineAt(range.head)
      const hit = view.moveToLineBoundary(range, end, true)
      let boundary = visualEdge(view, range, end, hit)
      if (boundary.head === range.head && range.head > line.from && range.head < line.to)
        boundary = view.moveToLineBoundary(range, end, false)
      // Cmd-Left and Cmd-Right follow Home and End even on RTL lines.
      if ((physical && view.textDirectionAt(range.head) === Direction.RTL) || boundary.head !== hit.head)
        adjusted = true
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
        adjusted = true
      } else if (textStart > line.from && start <= textStart) {
        head = range.head > textStart ? textStart : line.from
        adjusted = true
      }
      return extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head)
    })
    if (!adjusted && !wrapped) return false
    view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex),
      userEvent: wrapped ? "select.wrap" : "select", scrollIntoView: true })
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

export const listMovement: readonly KeyBinding[] = [
  { mac: "Alt-ArrowUp", run: blockEdge(false, false), shift: blockEdge(false, true) },
  { mac: "Alt-ArrowDown", run: blockEdge(true, false), shift: blockEdge(true, true) },
  { key: "ArrowUp", run: vertical(false, false), shift: vertical(false, true) },
  { key: "ArrowDown", run: vertical(true, false), shift: vertical(true, true) },
  { key: "Home", run: lineEdge(false, false), shift: lineEdge(false, true) },
  { key: "End", run: lineEdge(true, false), shift: lineEdge(true, true) },
  { mac: "Cmd-ArrowLeft", run: lineEdge(false, false, true), shift: lineEdge(false, true, true) },
  { mac: "Cmd-ArrowRight", run: lineEdge(true, false, true), shift: lineEdge(true, true, true) },
]
