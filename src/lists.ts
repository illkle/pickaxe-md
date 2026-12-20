import { syntaxTree } from "@codemirror/language"
import type { ChangeSpec, EditorState, Line } from "@codemirror/state"
import type { Command, KeyBinding } from "@codemirror/view"
import { countColumn } from "@codemirror/state"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

class Bullet extends WidgetType {
  toDOM(view: EditorView) {
    const bullet = view.dom.ownerDocument.createElement("span")
    bullet.className = "cm-lp-bullet"
    bullet.textContent = "•"
    return bullet
  }

  ignoreEvent() {
    return false
  }
}

const bullet = Decoration.replace({ widget: new Bullet() })
const number = Decoration.mark({ class: "cm-lp-number" })
const hidden = Decoration.replace({})

export const lists: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-lp-bullet, .cm-lp-number": { color: "var(--cm-lp-muted, #888)" },
    ".cm-lp-bullet": { display: "inline-block", width: "1em", textAlign: "end", textIndent: "0", fontSize: "1.18em", lineHeight: "1" },
    ".cm-lp-list-line": { paddingBlock: "1px" },
    ".cm-line.cm-lp-hanging:not(.cm-lp-quote-row)": {
      paddingInlineStart: "calc(6px + var(--cm-lp-hang))", textIndent: "calc(-1 * var(--cm-lp-hang))",
    },
    ".cm-lp-number": { fontVariantNumeric: "tabular-nums" },
  }),
  decorate(ref, state, ranges) {
    if (ref.name !== "ListMark") return
    const marker = ref.node
    const line = state.doc.lineAt(ref.from)
    ranges.push(Decoration.line({ class: "cm-lp-list-line" }).range(line.from))
    const prefix = line.text.slice(0, ref.from - line.from)
    if (prefix && !prefix.trim()) {
      ranges.push(Decoration.mark({ class: "cm-lp-indent" }).range(line.from, ref.from))
    }
    const next = marker.nextSibling
    const task = next?.name === "Task" && next.from <= line.to
    const end = task ? next.firstChild?.to ?? ref.to : ref.to
    if (state.selection.ranges.some(r => r.from <= end && r.to >= ref.from)) return
    const ordered = marker.parent?.parent?.name === "OrderedList"
    if (!prefix.trim()) {
      const indent = countColumn(prefix, state.tabSize)
      const width = ordered ? (ref.to - ref.from - 1) + "ch + .55em" : task ? "1.95em" : "1.45em"
      ranges.push(Decoration.line({ attributes: {
        class: "cm-lp-hanging",
        style: `--cm-lp-hang:calc(${indent} * var(--cm-lp-space, 1ch) + ${width})`,
      } }).range(line.from))
    }
    if (ordered) {
      ranges.push(number.range(ref.from, ref.to))
      return
    }
    // A task already has a visible marker. Keep its original indentation.
    if (task) {
      ranges.push(hidden.range(ref.from, next.from))
    } else {
      ranges.push(bullet.range(ref.from, ref.to))
    }
  },
}

function listPrefix(state: EditorState, line: Line) {
  const match = /^([ \t]*)(?:(\d+)([.)])|[-*+])(?=\s|$)/.exec(line.text)
  if (!match || syntaxTree(state).resolve(line.from + match[1].length, 1).name !== "ListMark") return
  return { indent: match[1], number: Number(match[2]), delimiter: match[3], size: match[2]?.length ?? 0 }
}

// Only renumber adjacent, consecutive siblings of an item that changed levels.
function indentItems(out: boolean): Command {
  return view => {
    const { state } = view
    if (state.readOnly || view.composing || state.selection.ranges.length !== 1) return false
    const { from, to } = state.selection.main
    const first = state.doc.lineAt(from).number
    const last = state.doc.lineAt(Math.max(from, to - 1)).number
    const changes: ChangeSpec[] = []
    const width = (indent: string) => countColumn(indent, state.tabSize)
    const item = listPrefix(state, state.doc.line(first))
    if (!item || (out && !item.indent)) return false
    const depth = width(item.indent)
    const shift = (indent: string) => out ? indent.replace(new RegExp("([ ]{1," + state.tabSize + "}|\\t)$"), "") : "\t" + indent
    const target = width(shift(item.indent))
    let next = 1
    if (item.number) {
      for (let i = first - 1; i > 0; i--) {
        const prev = listPrefix(state, state.doc.line(i))
        if (!prev || width(prev.indent) < target) break
        if (width(prev.indent) === target) {
          if (prev.delimiter === item.delimiter) next = prev.number + 1
          break
        }
      }
    }
    let old = item.number, sibling = item.number, descendants = true
    for (let i = first; i <= state.doc.lines; i++) {
      const line = state.doc.line(i)
      const current = listPrefix(state, line)
      if (!current) {
        if (i <= last) return false
        break
      }
      const level = width(current.indent)
      if (i > last && level <= depth) descendants = false
      const moved = i <= last || descendants
      if (!moved && level > depth) continue
      let number = current.number
      if (moved) {
        const insert = shift(current.indent)
        changes.push({ from: line.from, to: line.from + current.indent.length, insert })
        if (level === depth && item.number && current.delimiter === item.delimiter) {
          old = number + 1
          number = next++
        }
      } else {
        if (!item.number || current.delimiter !== item.delimiter) break
        if (level === depth && number === old) {
          old++
          number = sibling++
        } else if (out && level === target && number === next - 1) number = next++
        else break
      }
      if (current.size && number !== current.number) {
        const pos = line.from + current.indent.length
        changes.push({ from: pos, to: pos + current.size, insert: String(number) })
      }
    }
    view.dispatch({ changes, userEvent: "input.indent", scrollIntoView: true })
    return true
  }
}

const continueTask: Command = view => {
  const { state } = view
  const { main, ranges } = state.selection
  if (state.readOnly || view.composing || ranges.length !== 1 || !main.empty) return false
  const line = state.doc.lineAt(main.head)
  const match = /^([ \t]*[-+*]\s+)\[.\]\s+/u.exec(line.text)
  if (!match || !listPrefix(state, line) || main.head < line.from + match[0].length) return false
  const empty = !line.text.slice(match[0].length).trim()
  const from = empty ? line.from : main.head
  const insert = empty ? "" : state.lineBreak + match[1] + "[ ] "
  view.dispatch({ changes: { from, to: empty ? line.to : main.head, insert },
    selection: { anchor: from + state.toText(insert).length }, userEvent: "input", scrollIntoView: true })
  return true
}

export const listKeys: readonly KeyBinding[] = [
  { key: "Enter", run: continueTask },
  { key: "Tab", run: indentItems(false), shift: indentItems(true) },
]
