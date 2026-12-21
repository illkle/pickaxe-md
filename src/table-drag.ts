import { nativeRange, nativeSelection } from "./dom-selection.js"
import { textFlow } from "./direction.js"
import type { Placement } from "./table-cell.js"
import type { TableModel } from "./table-model.js"

// Save the visual endpoints before replacing the rendered label. The
// embedded editor measures them with its own folding and inline styles.
export function dragPlacement(box: HTMLElement, table: HTMLTableElement, content: HTMLElement,
  down: PointerEvent, area: boolean, boundary: Range | undefined, model: TableModel): Placement | undefined {
  const selection = nativeSelection(box)
  let range = nativeRange(box, selection)
  if (range?.collapsed && area && boundary) range = boundary
  const inside = !!selection && box.contains(selection.anchorNode) ||
    !!area && !!range && range.intersectsNode(table)
  // A drag out of the first/last row can leave a collapsed DOM caret
  // in the surrounding note. Its vertical position still gives us the
  // correct end of the origin cell.
  const outside = !area && !inside && selection?.isCollapsed && content.contains(selection.anchorNode)
  if (!area && !outside && (!inside || selection?.isCollapsed)) return
  // A drag past the last row can include the floating controls after
  // the table. Their rectangles would move the caret to the opposite
  // end of the origin cell. Restrict only the measurement, not the
  // browser's selection, and fall back to the press for an empty range.
  if (!inside && !outside) range = null
  if (range && !range.collapsed && range.intersectsNode(table)) {
    if (!table.contains(range.startContainer)) range.setStart(table, 0)
    if (!table.contains(range.endContainer)) range.setEnd(table, table.childNodes.length)
  }
  const rects = range?.getClientRects() ?? []
  const start = rects[0], end = rects[rects.length - 1]
  const rtl = textFlow(selection?.toString() ?? "") === "rtl"
  let placement: Placement = { x: down.clientX, y: down.clientY }
  if (start && end) {
    const first = { x: rtl ? start.right : start.left, y: start.top + start.height / 2 }
    const last = { x: rtl ? end.left : end.right, y: end.top + end.height / 2 }
    const distance = (point: typeof first) => Math.hypot(point.x - down.clientX, point.y - down.clientY)
    // The reference focuses the endpoint nearest the press. On first
    // entry into a ragged table it normalizes the offsets to source order.
    // Keep that direction without rewriting the Markdown to align it.
    placement = !model.aligned() ? { ...first, end: last, ordered: true } :
      distance(first) > distance(last) ? { ...first, end: last } : { ...last, end: first }
  }
  return placement
}

export class TableDrag {
  cancel?: () => void

  constructor(private readonly box: HTMLElement) {}

  start(event: PointerEvent, move: (event: PointerEvent) => void, finish?: () => void, cleanup?: () => void) {
    this.cancel?.()
    const doc = this.box.ownerDocument, win = doc.defaultView!
    const drag = new win.AbortController()
    const options = { signal: drag.signal, capture: true }
    this.cancel = () => drag.abort()
    drag.signal.addEventListener("abort", () => { this.cancel = undefined; cleanup?.() })
    doc.addEventListener("pointermove", e => {
      if (e.pointerId === event.pointerId) move(e)
    }, options)
    doc.addEventListener("pointerup", e => {
      if (e.pointerId !== event.pointerId) return
      drag.abort()
      finish?.()
    }, options)
    doc.addEventListener("pointercancel", e => { if (e.pointerId === event.pointerId) drag.abort() }, options)
    doc.addEventListener("keydown", e => { if (e.key === "Escape") drag.abort() }, options)
    win.addEventListener("blur", this.cancel, { signal: drag.signal })
  }
}
