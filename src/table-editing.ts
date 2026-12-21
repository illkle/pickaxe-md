import { EditorSelection, Text, type ChangeSet, type EditorState, type SelectionRange } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { formatSpec, type FormatCommand } from "./format.js"
import { bounds, cellOffset, cellText, type Cell, type TableModel, type TableSelection } from "./table-model.js"

export interface RowPatch { from: number, to: number, insert: string }

export function tableEdits(raw: string, next: string, start: number, together: boolean, patch?: RowPatch) {
  function edit(before: string, after: string, offset: number) {
    let left = 0, right = 0
    while (left < before.length && before[left] === after[left]) left++
    while (right < Math.min(before.length, after.length) - left &&
      before[before.length - 1 - right] === after[after.length - 1 - right]) right++
    return { from: offset + left, to: offset + before.length - right,
      insert: Text.of(after.slice(left, after.length - right).split("\n")) }
  }
  if (patch) return edit(raw.slice(patch.from, patch.to), patch.insert, start + patch.from)
  const lines = next.split("\n")
  if (together) return { from: start, to: start + raw.length, insert: Text.of(lines) }
  const old = raw.split("\n")
  if (old.length !== lines.length) return edit(raw, next, start)
  const changes = []
  for (let i = 0; i < old.length; i++) {
    if (old[i] !== lines[i]) changes.push(edit(old[i], lines[i], start))
    start += old[i].length + 1
  }
  return changes
}

export interface RangeFormat {
  changes: ChangeSet
  source: string
  selection: EditorSelection
  cell?: EditorSelection | "replace"
}

export function sourceRanges(doc: Text, start: number, model: TableModel, area: TableSelection) {
  const first = doc.lineAt(start).number
  const ranges: SelectionRange[] = []
  for (let r = area.top; r <= area.bottom; r++) {
    const row = model.rows[r]
    let at = doc.line(first + r + (r ? 1 : 0)).from + row.before.length
    for (let c = 0; c <= area.right && c < row.values.length; c++) {
      const raw = row.values[c]
      if (c >= area.left && raw.trim()) {
        const from = at + raw.length - raw.trimStart().length
        ranges.push(EditorSelection.range(from, from + raw.trim().length))
      }
      at += raw.length + 1
    }
  }
  return ranges
}

export function formatCells(state: EditorState, start: number, end: number, model: TableModel,
  area: TableSelection, command: FormatCommand, editing: { pos: Cell, editor: EditorView } | undefined,
  autoFormat: boolean) {
  const ranges = sourceRanges(state.doc, start, model, area)
  const spec = formatSpec(state, command, ranges)
  if (!spec || spec.changes.empty) {
    editing?.editor.focus()
    return
  }
  const { changes } = spec
  // Map cell boundaries in one pass. Never let a Markdown command
  // change a separator or spill into an unselected cell.
  const shifts = new Map<number, number>()
  let index = 0, safe = true
  changes.iterChangedRanges((from, to, _start, end) => {
    while (index < ranges.length && ranges[index].to < from) index++
    const range = ranges[index]
    if (!range || from < range.from || to > range.to) safe = false
    else shifts.set(range.from, end - to)
  })
  if (!safe) return
  const after = changes.apply(state.doc)
  let next = 0, shift = 0
  // A command confined to the active editor maps its individual
  // edits there. A multi-cell command replaces each affected value,
  // even if reapplying a color produces identical text in one cell.
  const active = editing && sourceRanges(state.doc, start, model, bounds(editing.pos))[0]
  const touched = active && shifts.has(active.from)
  let selection: EditorSelection | undefined
  if (touched && shifts.size === 1 && state.selection.ranges.every(r => r.from >= active.from && r.to <= active.to)) {
    const mapped = state.selection.map(changes)
    const raw = after.sliceString(active.from, changes.mapPos(active.to, 1))
    const offset = (at: number) => cellOffset(raw, at - active.from)
    selection = EditorSelection.create(mapped.ranges.map(r =>
      EditorSelection.range(offset(r.anchor), offset(r.head))), mapped.mainIndex)
    // Removing formatting in just the active cell is a local edit.
    // Let the cell's normal input path recalculate its column width.
    if (autoFormat && editing && !("selection" in spec && spec.selection)) {
      const { editor } = editing
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: cellText(raw) },
        selection, userEvent: "input.type.format" })
      editor.focus()
      return
    }
  }
  function value(raw: string) {
    if (!raw) return
    const range = ranges[next++], start = range.from + shift
    shift = shifts.get(range.from) ?? shift
    return after.sliceString(start, range.to + shift)
  }
  const format: RangeFormat = {
    changes, source: after.sliceString(start, changes.mapPos(end, 1)),
    selection: "selection" in spec && spec.selection instanceof EditorSelection
      ? spec.selection : state.selection.map(changes),
    cell: selection ?? (touched ? "replace" : undefined),
  }
  return { value, format }
}
