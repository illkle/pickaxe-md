import { Direction, type EditorView } from "@codemirror/view"
import { visualEdge } from "./direction.js"
import type { Placement } from "./table-cell.js"
import type { Cell } from "./table-model.js"
import type { CellSelection } from "./table-selection.js"

export function moveArrow(key: string, shift: boolean, pos: Cell, editor: EditorView | undefined,
  table: HTMLTableElement, selection: CellSelection, enter: (cell: Cell, placement: Placement) => void,
  leave: (before: boolean) => void) {
  const { row, col } = pos, { area } = selection, width = table.rows[0].cells.length
  const cell = ({ row, col }: Cell) => table.rows[row]?.cells[col]
  const range = editor?.state.selection.main
  const horizontal = key === "ArrowLeft" || key === "ArrowRight"
  const rtl = editor && range ? editor.textDirectionAt(range.head) === Direction.RTL : table.dir === "rtl"
  const backward = horizontal ? (key === "ArrowLeft") !== rtl : key === "ArrowUp"
  const step = backward ? -1 : 1
  if (area && !shift) {
    const { top, bottom, left, right } = area.bounds
    enter(backward ? { row: top, col: left } : { row: bottom, col: right }, backward ? 0 : Infinity)
    return true
  }
  if (!area && editor && range) {
    if (editor.state.selection.ranges.length > 1 || (!shift && !range.empty)) return false
    const edge = backward ? 0 : editor.state.doc.length
    if (horizontal) {
      if (range.head !== edge) return false
    } else if (shift) {
      if (visualEdge(editor, range, !backward).head !== edge) return false
    } else {
      // A vertical step near a wrap can land on the same visual
      // row even with more text in that direction. Cross into the
      // next cell only when the caret cannot move to another row.
      const step = editor.moveVertically(range, !backward)
      const here = editor.coordsAtPos(range.head), there = editor.coordsAtPos(step.head)
      if (here && there ? here.top !== there.top : step.head !== range.head) return false
    }
  }
  if (shift) {
    const origin = area?.head ?? pos
    const target = { row: origin.row + (horizontal ? 0 : step), col: origin.col + (horizontal ? step : 0) }
    if (cell(target)) {
      selection.select(area?.anchor ?? pos, target)
      cell(target).scrollIntoView({ block: "nearest", inline: "nearest" })
    }
    return true
  }
  const index = row * width + col + step * (horizontal ? 1 : width)
  const next = { row: Math.floor(index / width), col: index % width }
  const target = cell(next)
  if (!target) leave(backward)
  else if (horizontal) {
    // The source determines which cell to enter. The destination's
    // direction determines which edge of its text is nearest.
    const end = (key === "ArrowLeft") !== target.matches(":dir(rtl)")
    enter(next, end ? Infinity : 0)
  } else enter(next, backward ? "lastLine" : 0)
  return true
}
