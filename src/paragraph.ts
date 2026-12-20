import { EditorSelection, Text, type ChangeSpec, type Line } from "@codemirror/state"
import type { Command, EditorView } from "@codemirror/view"
import { linePrefix } from "./list-editing.js"

export const paragraphLabels = {
  bulletList: "Bullet list", orderedList: "Numbered list", taskList: "Task list",
  heading1: "Heading 1", heading2: "Heading 2", heading3: "Heading 3",
  heading4: "Heading 4", heading5: "Heading 5", heading6: "Heading 6",
  body: "Body", quote: "Quote",
}
export type ParagraphCommand = keyof typeof paragraphLabels

// Apply a single decision to all selected lines. Multiple cursors on the
// same line must not add two markers. The final line is included even
// when the selection ends at its first character.
export function paragraph(view: EditorView, command: ParagraphCommand) {
  const { state } = view
  if (state.readOnly || view.composing) return false
  const single = state.selection.ranges.length === 1
  const lines: Line[] = []
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from), last = state.doc.lineAt(range.to)
    for (let i = first.number; i <= last.number; i++) {
      if (i === lines.at(-1)?.number) continue
      const line = state.doc.line(i)
      if (command === "quote" || single && first.number === last.number || line.text.trim()) lines.push(line)
    }
  }
  const items = lines.map(line => {
    const prefix = linePrefix(line.text)
    return { line, ...prefix, task: /\[(.)\] $/.exec(prefix.marker)?.[1],
      quoted: /^[ \t]*> ?/.exec(line.text)?.[0] ?? "" }
  })
  const unquote = items.every(item => item.quoted)
  const unlist = command === "orderedList" ? items.every(item => item.number)
    : items.every(item => item.marker && !item.number && !item.task)
  const allTasks = items.every(item => item.task)
  const check = items.some(item => item.task === " ")
  const edits: ChangeSpec[] = []
  const moved = new Map<number, number>()
  const deltas = new Map<number, number>()
  const counters = new Map<number, number>()
  let quotes = -1
  for (const item of items) {
    const { line, lead, marker, depth } = item
    const replace = (start: number, length: number, insert: string) => {
      if (line.text.slice(start, start + length) === insert) return
      const from = line.from + start
      edits.push({ from, to: from + length, insert })
      deltas.set(line.from, insert.length - length)
    }
    if (command === "quote") {
      if (unquote) replace(0, item.quoted.length, "")
      else if (!item.quoted) replace(0, 0, "> ")
    } else if (command === "body" || command.startsWith("heading")) {
      const current = /^#{1,6} /.exec(line.text.slice(lead.length))?.[0] ?? ""
      const heading = command === "body" ? "" : "#".repeat(Number(command.at(-1))) + " "
      if (current && current === heading) {
        const from = line.from + lead.length, to = from + current.length
        for (const r of state.selection.ranges) if (r.empty && r.head > from && r.head < to) moved.set(r.head, from)
      } else replace(lead.length, current.length, heading)
    } else {
      let next = ""
      if (command === "taskList") {
        next = marker.replace(/\[.\] $/, "") || "- "
        if (allTasks) next += check ? "[x] " : "[ ] "
        else if (!item.task) next += "[ ] "
      } else if (!unlist && command === "orderedList") {
        if (quotes !== item.quotes) counters.clear()
        quotes = item.quotes
        for (const level of counters.keys()) if (level > depth) counters.delete(level)
        const number = (counters.get(depth) ?? 0) + 1
        counters.set(depth, number)
        next = number + ". "
      } else if (!unlist) next = "- "
      replace(0, lead.length + marker.length, lead + next)
    }
  }
  if (!edits.length && !moved.size) return true
  const changes = state.changes(edits)
  const ranges = state.selection.ranges.map(r => {
    if (r.empty) {
      const delta = single ? deltas.get(r.head) ?? 0 : 0
      return EditorSelection.cursor(changes.mapPos(moved.get(r.head) ?? r.head, -1) + Math.max(0, delta))
    }
    const a = changes.mapPos(r.from, 1), b = changes.mapPos(r.to, -1)
    return r.head < r.anchor ? EditorSelection.range(b, a) : EditorSelection.range(a, b)
  })
  view.dispatch({ changes, selection: EditorSelection.create(ranges, state.selection.mainIndex),
    userEvent: "input.type.paragraph", scrollIntoView: true })
  return true
}

export const insertCodeBlock: Command = view => {
  const { state } = view
  if (state.readOnly || view.composing) return false
  const { from, to, anchor, head } = state.selection.main
  const start = state.doc.lineAt(from).from, end = state.doc.lineAt(to).to
  const fence = "```"
  view.dispatch({ changes: [{ from: start, insert: Text.of([fence, ""]) }, { from: end, insert: Text.of(["", fence]) }],
    selection: { anchor: anchor + 4, head: head + 4 }, userEvent: "input.code", scrollIntoView: true })
  return true
}

export const insertHorizontalRule: Command = view => {
  const { state } = view
  if (state.readOnly || view.composing) return false
  view.dispatch(state.changeByRange(({ from, to }) => {
    const insert = Text.of(state.doc.lineAt(from).from === from ? ["", "---", ""] : ["", "", "---", ""])
    return { changes: { from, to, insert }, range: EditorSelection.cursor(from + insert.length) }
  }), { userEvent: "input.rule", scrollIntoView: true })
  return true
}
