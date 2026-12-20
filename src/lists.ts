import { inside, linePrefix } from "./list-editing.js"
import type { EditorState, Line } from "@codemirror/state"
import type { Command, KeyBinding } from "@codemirror/view"
import { indentWidth, markerWidth } from "./indent.js"
import { EditorSelection } from "@codemirror/state"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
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
  theme: EditorView.baseTheme({
    ".cm-lp-bullet, .cm-lp-number": { color: "var(--cm-lp-muted, #888)" },
    ".cm-lp-list-mark, .cm-lp-bullet, .cm-lp-number": { marginInlineStart: ".75em", fontVariantNumeric: "tabular-nums" },
    ".cm-lp-bullet": { display: "inline-block", position: "relative", width: ".45em",
      textAlign: "center", textIndent: "0", lineHeight: "1", WebkitTextFillColor: "transparent" },
    ".cm-lp-bullet-plus": { width: ".61em" },
    ".cm-lp-bullet::after": { content: '""', position: "absolute", inset: "0", margin: "auto",
      width: ".31em", height: ".31em", borderRadius: "50%", backgroundColor: "currentColor" },
    ".cm-lp-list-line": { paddingBlock: ".075em" },
    ".cm-line.cm-lp-hanging:not(.cm-lp-quote-row)": {
      paddingInlineStart: "calc(6px + var(--cm-lp-hang))", textIndent: "calc(-1 * var(--cm-lp-hang))",
    },
  }),
  decorate(ref, state, ranges) {
    if (ref.name !== "ListMark") return
    const marker = ref.node
    const line = state.doc.lineAt(ref.from)
    if (ref.to >= line.to) return
    ranges.push(Decoration.line({ class: "cm-lp-list-line" }).range(line.from))
    const prefix = line.text.slice(0, ref.from - line.from)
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
  const item = !!match.marker && !inside(state, line, false)
  return { item, pos: line.from + (item ? match.size : match.lead.length) }
}

// Preserve the horizontal offset from the label across changes in indentation,
// list numbering and checkbox width. Let CodeMirror handle wrapped lines.
function vertical(down: boolean, extend: boolean): Command {
  return view => {
    const { state } = view
    if (view.composing || previewMode(state) === "source") return false
    let adjusted = false
    const ranges = state.selection.ranges.map(range => {
      if (!extend && !range.empty) return EditorSelection.cursor(down ? range.to : range.from)
      const current = state.doc.lineAt(range.head)
      const number = current.number + (down ? 1 : -1)
      if (number >= 1 && number <= state.doc.lines) {
        const row = state.doc.line(number)
        if (state.facet(renderedLine).some(test => test(state, row)) &&
            view.moveToLineBoundary(range, down, true).head === (down ? current.to : current.from)) {
          adjusted = true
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
            if (state.doc.lineAt(corrected.head).number === target.number) {
              next = corrected
              adjusted = true
            }
          }
        }
      }
      if (next.head === range.head) next = view.moveToLineBoundary(range, down)
      return extend ? EditorSelection.range(range.anchor, next.head, next.goalColumn) : next
    })
    if (!adjusted) return false
    view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex), userEvent: "select", scrollIntoView: true })
    return true
  }
}

function home(extend: boolean): Command {
  return view => {
    const { state } = view
    let adjusted = false
    const ranges = state.selection.ranges.map(range => {
      const line = state.doc.lineAt(range.head)
      const textStart = line.from + linePrefix(line.text).size
      const start = view.moveToLineBoundary(range, false, true).head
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
    if (!adjusted) return false
    view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex), userEvent: "select", scrollIntoView: true })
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
  { key: "Home", run: home(false), shift: home(true) },
  { mac: "Cmd-ArrowLeft", run: home(false), shift: home(true) },
]
