import type { SyntaxNode } from "@lezer/common"
import { syntaxTree } from "@codemirror/language"
import { countColumn, EditorSelection, EditorState, type ChangeSpec, type Line, Text } from "@codemirror/state"
import type { Command, EditorView, KeyBinding } from "@codemirror/view"

export function linePrefix(text: string) {
  const lead = /^[\s>]*/.exec(text)![0]
  const item = /^(?:[-+*]|(\d{1,9})[.)]) (?:\[.\] )?/.exec(text.slice(lead.length))
  const marker = item?.[0] ?? ""
  const quote = lead.lastIndexOf(">") + 1
  const offset = quote && lead[quote] === " " ? quote + 1 : quote
  const indent = lead.slice(offset)
  return {
    lead, marker, offset, indent, size: lead.length + marker.length,
    number: item?.[1], depth: Math.floor(countColumn(indent, 4) / 4),
    quotes: lead.split(">").length - 1,
  }
}

export function inside(state: EditorState, line: Line, includeIndented: boolean) {
  const pos = line.from + line.text.match(/^\s*/)![0].length
  for (let node: SyntaxNode | null = syntaxTree(state).resolve(pos, 1); node; node = node.parent) {
    if (node.name === "FencedCode" || node.name === "HTMLBlock" || includeIndented && node.name === "CodeBlock") return true
  }
  return false
}

function neighbor(doc: Text, number: number, dir: 1 | -1) {
  for (let i = number + dir; i > 0 && i <= doc.lines; i += dir) {
    const line = doc.line(i)
    if (line.text.trim()) return line
  }
}

function outdent(indent: string, width: number) {
  const columns = Math.max(0, countColumn(indent, width) - width)
  return "\t".repeat(Math.floor(columns / width)) + " ".repeat(columns % width)
}

function nextMarker(item: ReturnType<typeof linePrefix>, first = false) {
  const bullet = item.number ? (first ? 1 : Number(item.number) + 1) + item.marker[item.number.length] : item.marker[0]
  return bullet + (item.marker.endsWith("] ") ? " [ ] " : " ")
}

// Enter starts a sibling, Shift-Enter keeps a hanging indent. A single
// selection transaction covers all carets and all line separator styles.
function newline(soft: boolean): Command {
  return view => {
    const { state } = view
    if (state.readOnly || view.composing) return false
    const { doc } = state
    const spec = state.changeByRange(range => {
      const { from, to } = range
      const line = doc.lineAt(from)
      const col = from - line.from
      const replace = (start: number, end: number, insert: string) => ({
        changes: { from: start, to: end, insert },
        range: EditorSelection.cursor(start + state.toText(insert).length),
      })
      const split = (prefix: string, end = to) => replace(from, end, state.lineBreak + prefix)
      let item = linePrefix(line.text)
      const tail = line.text.slice(col)
      if (soft || inside(state, line, false)) {
        return split(range.empty && col >= item.size ? item.lead + " ".repeat(item.marker.length) : "")
      }
      if (!range.empty || !item.size || col < item.size) {
        const last = doc.lineAt(to)
        if (last.number !== line.number) return split("")
        const spaces = /^\s*/.exec(line.text)![0]
        if (col <= spaces.length && range.empty) {
          const columns = countColumn(spaces, state.tabSize)
          const indent = "\t".repeat(Math.floor(columns / state.tabSize)) + " ".repeat(columns % state.tabSize)
          return replace(line.from, line.from + spaces.length, state.lineBreak + indent)
        }
        return split(spaces, to + /^\s*/.exec(line.text.slice(to - line.from))![0].length)
      }
      if (!item.marker) {
        // A continuation aligned with the preceding label resumes its list.
        for (let i = line.number - 1; i > 0; i--) {
          const prev = linePrefix(doc.line(i).text)
          if (prev.size < item.size) break
          if (prev.size === item.size && prev.marker) { item = prev; break }
        }
      }
      if (!line.text.slice(item.size).trim()) {
        const { lead } = item
        if (!lead) return replace(line.from, from, "")
        if (/> ?$/.test(lead)) {
          if (item.marker) return replace(line.from + lead.length, from, "")
          const outer = lead.replace(/> ?$/, "")
          const prev = line.number > 1 ? doc.line(line.number - 1) : null
          if (prev?.text === lead) {
            return replace(prev.from + outer.length, from, state.lineBreak + outer)
          }
          return replace(line.from + outer.length, from, state.lineBreak + outer)
        }
        const start = lead.endsWith("\t") ? lead.length - 1 : lead.replace(/ {1,4}$/, "").length
        const result = replace(line.from + start, line.from + lead.length, "")
        result.range = EditorSelection.cursor(from - (lead.length - start))
        return result
      }
      if (!item.marker) return split(item.lead)
      const rest = linePrefix(tail)
      if (!tail) {
        const child = neighbor(doc, line.number, 1)
        const next = child && linePrefix(child.text)
        if (next?.marker && next.quotes === item.quotes && next.depth > item.depth) {
          return split(next.lead + nextMarker(next, true))
        }
      }
      return split(item.lead + (rest.marker ? "" : nextMarker(item)), to + rest.lead.length)
    })
    view.dispatch(spec, { userEvent: "input.type", scrollIntoView: true })
    return true
  }
}

function indent(out: boolean): Command {
  return view => {
    const { state } = view
    if (state.readOnly || view.composing) return false
    const { doc } = state
    const changes: ChangeSpec[] = []
    let handled = 0
    for (const range of state.selection.ranges) {
      const first = doc.lineAt(range.from)
      const start = Math.max(first.number, handled + 1)
      let last = doc.lineAt(Math.max(range.from, range.to - 1)).number
      if (start > last) continue
      const item = linePrefix(first.text)
      if (item.marker && !inside(state, first, true)) {
        if (!out) {
          const above = neighbor(doc, first.number, -1)
          const parent = above && linePrefix(above.text)
          if (!parent?.marker || parent.depth < item.depth || parent.quotes !== item.quotes) continue
        } else if (!item.indent && !/^\s/.test(item.lead)) continue
        // Carry children and continuation lines along with the selected item.
        for (let i = last + 1; i <= doc.lines; i++) {
          const row = doc.line(i)
          if (!row.text.trim()) continue
          const next = linePrefix(row.text)
          if (next.depth <= item.depth || next.quotes !== item.quotes) break
          last = i
        }
      }
      for (let i = start; i <= last; i++) {
        const line = doc.line(i)
        const { offset, indent } = linePrefix(line.text)
        const at = line.from + offset
        if (!out) changes.push({ from: at, insert: "\t" })
        else if (indent) changes.push({ from: at, to: at + indent.length, insert: outdent(indent, state.tabSize) })
        else if (/^\s/.test(line.text)) changes.push({ from: line.from, to: line.from + /^\s+/.exec(line.text)![0].length })
      }
      handled = last
    }
    if (!changes.length) return true
    const set = state.changes(changes)
    const selection = state.selection.ranges.map(r => EditorSelection.range(set.mapPos(r.anchor, 1), set.mapPos(r.head, 1)))
    view.dispatch({ changes: set, selection: EditorSelection.create(selection, state.selection.mainIndex),
      userEvent: "input.indent", scrollIntoView: true })
    return true
  }
}

export const listKeys: readonly KeyBinding[] = [
  { key: "Enter", run: newline(false), shift: newline(true) },
  { key: "Tab", run: indent(false), shift: indent(true) },
]

// Recompute only the affected run of siblings. Don't normalize a file on
// load, during IME composition, or when a host dispatches a document change.
export const orderedLists = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || tr.isUserEvent("input.type.compose") ||
      !(tr.isUserEvent("input.type") || tr.isUserEvent("input.indent") || tr.isUserEvent("input.paste") ||
        tr.isUserEvent("delete"))) return tr
  const doc = tr.newDoc, before = tr.startState.doc
  const changed = new Set<number>()
  tr.changes.iterChangedRanges((_, __, from, to) => {
    const end = Math.min(doc.lines, doc.lineAt(to).number + 1)
    for (let i = doc.lineAt(from).number; i <= end; i++) changed.add(i)
  })
  const updates: ChangeSpec[] = []
  const numbers = new Map<number, number>()
  const old = tr.changes.invertedDesc
  for (const index of changed) {
    if (numbers.has(index)) continue
    const line = doc.line(index)
    const item = linePrefix(line.text)
    if (!item.number) continue
    const prior = before.lineAt(old.mapPos(line.to))
    if (inside(tr.startState, prior, false)) continue
    const original = linePrefix(prior.text)
    let expected = original.depth === item.depth ? Number(item.number) : 1
    for (let i = index - 1; i > 0; i--) {
      const row = doc.line(i)
      if (!row.text.trim()) continue
      const previous = linePrefix(row.text)
      if (previous.quotes !== item.quotes || previous.depth < item.depth) break
      if (previous.depth > item.depth) continue
      if (previous.number) expected = (numbers.get(i) ?? Number(previous.number)) + 1
      else if (previous.marker && !tr.isUserEvent("input.paste")) expected = 1
      else {
        // Deleting just the first digit or delimiter leaves the rest of the
        // first line intact. The next sibling inherits the old start number.
        const oldRow = before.lineAt(old.mapPos(row.from))
        const removed = linePrefix(oldRow.text)
        if (removed.number && removed.depth === item.depth && removed.quotes === item.quotes) {
          expected = Number(removed.number)
        }
      }
      break
    }
    if (index === 1 && prior.number > 1 && original.number) expected = Number(linePrefix(before.line(1).text).number ?? expected)
    for (let i = index; i <= doc.lines; i++) {
      const row = doc.line(i)
      if (!row.text.trim()) continue
      const next = linePrefix(row.text)
      if (next.quotes !== item.quotes || next.depth < item.depth) break
      if (next.depth > item.depth) continue
      if (!next.number || numbers.has(i)) break
      numbers.set(i, expected)
      if (String(expected) !== next.number) {
        const pos = row.from + next.lead.length
        updates.push({ from: pos, to: pos + next.number.length, insert: String(expected) })
      } else if (i > index) break
      expected++
    }
  }
  return updates.length ? [tr, { changes: updates, sequential: true }] : tr
})

// Pasting a list into a fresh item keeps the destination's bullet and
// numbering. A status from the clipboard takes precedence over an empty box.
export function pasteList(view: EditorView, text: string) {
  const { state } = view
  if (!text || !/^[>\s]*(?:[-+*]|\d+[.)]) /.test(text)) return false
  const lines = state.toText(text)
  const distribute = lines.lines > 1 && lines.lines === state.selection.ranges.length
  let index = 0, handled = false
  const spec = state.changeByRange(range => {
    const { from, to } = range
    const part = distribute ? lines.line(++index).text : lines.toString()
    const line = state.doc.lineAt(from)
    const target = linePrefix(line.text.slice(0, from - line.from))
    const source = linePrefix(part.split("\n", 1)[0])
    let start = from, insert = part
    if (target.marker && line.from + target.size === from && source.marker && !inside(state, line, false)) {
      handled = true
      const bullet = target.marker.split(" ", 1)[0]
      const task = /\[.\] $/.exec(source.marker) ?? /\[.\] $/.exec(target.marker)
      start = line.from + target.lead.length
      insert = bullet + " " + (task?.[0] ?? "") + part.slice(source.size)
    }
    return { changes: { from: start, to, insert: Text.of(insert.split("\n")) },
      range: EditorSelection.cursor(start + insert.length) }
  })
  if (handled) view.dispatch(spec, { userEvent: "input.paste", scrollIntoView: true })
  return handled
}
