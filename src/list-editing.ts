import type { SyntaxNode } from "@lezer/common"
import { foldedRanges, syntaxTree } from "@codemirror/language"
import { indentParts } from "./indent.js"
import { countColumn, EditorSelection, EditorState, type ChangeSpec, type Line, Text, Transaction } from "@codemirror/state"
import type { Command, EditorView, KeyBinding } from "@codemirror/view"

export function linePrefix(text: string) {
  const lead = /^[\s>]*/.exec(text)![0]
  const item = /^(?:[-+*]|(\d{1,9})[.)]) (?:\[.\] )?/.exec(text.slice(lead.length))
  const marker = item?.[0] ?? ""
  const quote = lead.lastIndexOf(">") + 1
  const offset = quote && lead[quote] === " " ? quote + 1 : quote
  const indent = lead.slice(offset)
  const outer = quote ? indentParts(lead.slice(quote)) : null
  const remaining = outer?.depth ? lead.slice(quote + outer.full.length).replace(/^ /, "") : indent
  const depth = (outer?.depth ?? 0) + (remaining ? indentParts(remaining).depth : 0)
  return {
    lead, marker, offset, indent, size: lead.length + marker.length,
    number: item?.[1], depth,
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

function indentation(indent: string, width: number, out = false) {
  const columns = Math.max(0, countColumn(indent, width) - (out ? width : 0))
  return "\t".repeat(Math.floor(columns / width)) + " ".repeat(columns % width)
}

function nextMarker(item: ReturnType<typeof linePrefix>, first = false) {
  const bullet = item.number ? (first ? item.number : Number(item.number) + 1) + item.marker[item.number.length] : item.marker[0]
  return bullet + (item.marker.endsWith("] ") ? " [ ] " : " ")
}

// Enter starts a sibling, Shift-Enter keeps a hanging indent. A single
// selection transaction covers all carets and all line separator styles.
function newline(soft: boolean): Command {
  return view => {
    const { state } = view
    if (state.readOnly || view.composing) return false
    const { doc, selection } = state
    // Continuation is one operation for the entire selection. If one
    // caret cannot continue its prefix, use ordinary line breaks for all.
    const continueAll = selection.ranges.every(r => {
      const row = doc.lineAt(r.from), size = linePrefix(row.text).size
      return r.empty && size > 0 && r.from >= row.from + size
    })
    const align = soft || inside(state, doc.lineAt(selection.main.from), false)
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
      if (align) return split(continueAll ? item.lead + " ".repeat(item.marker.length) : "")
      if (!continueAll) {
        const last = doc.lineAt(to)
        const spaces = /^\s*/.exec(line.text)![0]
        const indent = indentation(spaces, state.tabSize)
        // Plain Enter between adjacent brackets opens a blank editing
        // line. Shift-Enter, lists and code use their own continuation.
        if (range.empty && !item.size && col > 0 && ["()", "[]", "{}"].includes(line.text.slice(col - 1, col + 1))) {
          return { changes: { from, insert: state.lineBreak.repeat(2) }, range: EditorSelection.cursor(from + 1) }
        }
        const end = last.number === line.number ? to + /^\s*/.exec(line.text.slice(to - line.from))![0].length : to
        if (col <= spaces.length && (!line.from || spaces.length === line.length)) return replace(line.from, end, state.lineBreak + indent)
        return split(indent, end)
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
      if (!tail && state.selection.ranges.length === 1) {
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

// Lists are nested by tabs or complete four-space groups. Continuation
// text belongs to the item as soon as its first column is farther in.
// Work in the enclosing quote's coordinates throughout a subtree.
function afterQuotes(text: string, count: number) {
  let index = 0
  for (let i = 0; i < count; i++) {
    const next = text.indexOf(">", index)
    if (next < 0) return 0
    index = next + 1
  }
  return count && text[index] === " " ? index + 1 : index
}

function indent(out: boolean): Command {
  return view => {
    const { state } = view
    if (state.readOnly || view.composing) return false
    const { doc } = state, folds = foldedRanges(state)
    function describe(number: number) {
      const row = doc.line(number), prefix = linePrefix(row.text)
      const blank = row.length === prefix.lead.length
      return { row, prefix, blank, columns: countColumn(prefix.indent, 4),
        list: !!prefix.marker && !inside(state, row, true) }
    }
    type Row = ReturnType<typeof describe>
    const rows = new Map<number, Row>()
    function get(number: number) {
      let info = rows.get(number)
      if (!info) rows.set(number, info = describe(number))
      return info
    }
    function columnsAt(row: Row, depth: number) {
      const lead = row.prefix.lead.slice(afterQuotes(row.prefix.lead, depth))
      return countColumn(/^[ \t]*/.exec(lead)![0], 4)
    }
    function childOf(row: Row, parent: Row) {
      if (row.prefix.quotes !== parent.prefix.quotes)
        return row.prefix.quotes > parent.prefix.quotes && columnsAt(row, parent.prefix.quotes) > parent.columns
      return row.list ? row.prefix.depth > parent.prefix.depth : row.columns > parent.columns
    }
    function hasSibling(row: Row) {
      for (let i = row.row.number - 1; i > 0; i--) {
        const previous = get(i)
        if (previous.blank || childOf(previous, row)) continue
        if (previous.list)
          return previous.prefix.quotes === row.prefix.quotes && previous.prefix.depth === row.prefix.depth
        if (previous.prefix.quotes < row.prefix.quotes || !columnsAt(previous, row.prefix.quotes)) return false
      }
      return false
    }
    function through(row: Row) {
      let last = row.row.number
      for (let i = last + 1; i <= doc.lines; i++) {
        const next = get(i)
        if (next.blank) continue
        if (!childOf(next, row)) break
        last = i
      }
      return last
    }
    function folded({ row }: Row) {
      let hidden = false
      folds.between(row.from, row.to, (from, to) => { if (from <= row.to && row.to < to) hidden = true })
      return hidden
    }
    const moved = new Set<number>(), deferred = new Set<number>()
    const spec = state.changeByRange(range => {
      const changes: ChangeSpec[] = []
      const start = doc.lineAt(range.from).number, last = doc.lineAt(Math.max(range.from, range.to - 1)).number
      let entered = false
      const pending = new Map<number, number>()
      for (let i = start; i <= last; i++) {
        if (moved.has(i)) continue
        const current = get(i)
        if (!current.list) {
          const offset = out && /^\s+>/.test(current.prefix.lead) ? 0 : current.prefix.offset
          pending.set(i, offset)
          continue
        }
        if (!out && !entered && !deferred.has(i) && !hasSibling(current)) { pending.clear(); break }
        entered = true
        if (out && !current.columns) continue
        const end = through(current)
        // Tab on a selection leaves unselected child items at their old
        // depth. A caret, a folded subtree and Shift-Tab move a whole item.
        for (let j = i; j <= end; j++) {
          const child = get(j)
          if (!out && !range.empty && j > last && child.list &&
              child.prefix.quotes === current.prefix.quotes && !folded(child)) {
            deferred.add(j)
            j = through(child)
          } else pending.set(j, afterQuotes(child.prefix.lead, current.prefix.quotes))
        }
        i = end
      }
      for (const [number, offset] of pending) {
        moved.add(number)
        const { row } = get(number), at = row.from + offset
        if (!out) changes.push({ from: at, insert: "\t" })
        else {
          const lead = /^[ \t]*/.exec(row.text.slice(offset))![0]
          if (!lead) continue
          const insert = !offset && row.text[lead.length] === ">" ? "" : indentation(lead, state.tabSize, true)
          let same = 0
          while (same < insert.length && lead[same] === insert[same]) same++
          changes.push({ from: at + same, to: at + lead.length, insert: insert.slice(same) })
        }
      }
      if (!changes.length) return { range }
      const set = state.changes(changes)
      return { changes: set, range: EditorSelection.range(set.mapPos(range.anchor, 1), set.mapPos(range.head, 1)) }
    })
    // Even a no-op dedent exposes a caret inside a collapsed section.
    if (!spec.changes.empty || folds.size) view.dispatch(spec, { userEvent: out ? "delete.dedent" : "input.indent", scrollIntoView: true })
    return true
  }
}

export const listKeys: readonly KeyBinding[] = [
  { key: "Enter", run: newline(false), shift: newline(true) },
  { key: "Tab", run: indent(false), shift: indent(true) },
]

// An unindented paragraph can continue a list. A heading, a fence, a
// thematic break or a blank separating that paragraph ends the run.
const blockStart = /^\s*(?:#{1,6}\s|[`~]{3}|([*_-])(?:\s*\1){2,}\s*$)/

type Prefix = ReturnType<typeof linePrefix>
function* siblings(doc: Text, index: number, item: Prefix, step: 1 | -1, origin = false) {
  let gap = false
  let paragraph = false
  for (let i = index; i > 0 && i <= doc.lines; i += step) {
    const row = doc.line(i)
    const prefix = linePrefix(row.text)
    if (!row.length || step < 0 && !origin && row.length === prefix.lead.length) {
      if (step < 0 && (paragraph || item.quotes > prefix.quotes)) break
      gap = true
    } else if (!prefix.marker) {
      if (!prefix.lead && (blockStart.test(row.text) || (step < 0 ? item.quotes : gap))) break
      paragraph = true
    } else {
      if (prefix.depth < item.depth || step < 0 && prefix.quotes < item.quotes) break
      if (prefix.depth !== item.depth || prefix.quotes !== item.quotes) continue
      if (prefix.number) yield { row, prefix, value: Number(prefix.number) }
      else if (!origin) break
    }
  }
}

// When a block splits a list, both parts inherit the original start.
// A marker typed explicitly at the beginning of a new run wins.
function originalStart(doc: Text, row: Line, item: Prefix) {
  let first = 1
  const original = linePrefix(row.text)
  if (original.depth === item.depth) {
    for (const { value } of siblings(doc, row.number, original, -1, true)) first = value
  }
  return first
}

export const orderedLists = EditorState.transactionFilter.of(tr => {
  // Split line and insert blank line use the bare "input" event. A
  // transpose can also split a list by moving a newline or its marker.
  if (!tr.docChanged || tr.annotation(Transaction.userEvent) !== "input" &&
      !["input.type", "input.indent", "input.paste", "input.rule", "input.callout", "move.character",
        "input.footnote", "input.link", "input.insertTable", "input.code", "delete"].some(event => tr.isUserEvent(event))) return tr
  const doc = tr.newDoc, before = tr.startState.doc
  const changed = new Map<number, boolean>()
  tr.changes.iterChangedRanges((_, __, from, to) => {
    const end = doc.lineAt(to).number
    for (let i = doc.lineAt(from).number; i <= end; i++) changed.set(i, true)
    if (end < doc.lines) changed.set(end + 1, false)
  })
  const updates: ChangeSpec[] = []
  const numbered = new Set<number>()
  const old = tr.changes.invertedDesc
  const wrapping = tr.isUserEvent("input.code") ? tr.startState.selection.main : null
  for (const [index, edited] of changed) {
    if (numbered.has(index)) continue
    const line = doc.line(index)
    const item = linePrefix(line.text)
    if (!item.number) continue
    const prior = before.lineAt(old.mapPos(line.to))
    // Preserve numeric literals, including when wrapping a selection in a fence.
    if (inside(tr.startState, prior, false) || wrapping && prior.from <= wrapping.to && prior.to >= wrapping.from) continue
    const previous = siblings(doc, index - 1, item, -1).next().value
    let expected = previous ? previous.value + 1
      : edited && linePrefix(prior.text).marker.split("[")[0] !== item.marker.split("[")[0]
        ? Number(item.number) : originalStart(before, prior, item)
    for (const { row, prefix } of siblings(doc, index, item, 1)) {
      if (numbered.has(row.number)) break
      numbered.add(row.number)
      if (String(expected) !== prefix.number) {
        const pos = row.from + prefix.lead.length
        // Replace the numeric marker as a unit. A cursor within the
        // number moves to its start, a selected label stays on its side.
        const separator = prefix.marker.slice(prefix.number!.length, prefix.number!.length + 2)
        updates.push({ from: pos, to: pos + prefix.number!.length + separator.length, insert: expected + separator })
      } else if (row.number !== index) break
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
