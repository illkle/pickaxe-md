import { tableActions } from "./table-menu.js"
import type { Cell, TableAction } from "./table-model.js"

export type Axis = "row" | "column"

interface Controls {
  action(command: TableAction | "source", pos?: Cell): void
  menu(event: MouseEvent, axis: Axis, pos: Cell): void
  select(axis: Axis, pos: Cell, event?: PointerEvent): void
}

// Anchor a grip to each edge cell so it can be reached directly from
// outside the table. The browser tracks resizing, wrapping and scrolling.
export function installTools(table: HTMLTableElement, controls: Controls) {
  const doc = table.ownerDocument
  const wrap = doc.createElement("div")
  wrap.className = "cm-lp-table-body"
  table.replaceWith(wrap)
  wrap.append(table)
  const tools = doc.createElement("div")
  tools.className = "cm-lp-table-tools"
  wrap.append(tools)
  const rows = table.rows.length, cols = table.rows[0].cells.length

  const select = doc.createElement("select")
  select.setAttribute("aria-label", "Table actions")
  for (const [value, label] of Object.entries({ "": "⋯", ...tableActions })) {
    const option = doc.createElement("option")
    option.value = value
    option.textContent = label
    select.append(option)
  }
  select.onchange = () => {
    const action = select.value as keyof typeof tableActions
    select.value = ""
    if (action) controls.action(action)
  }
  tools.append(select)

  function button(parent: HTMLElement, name: string, label: string) {
    const element = doc.createElement("button")
    element.type = "button"
    element.setAttribute("aria-label", label)
    element.title = label
    element.className = "cm-lp-table-tool cm-lp-" + name
    element.onmousedown = e => e.preventDefault()
    parent.append(element)
    return element
  }
  button(tools, "addColumn", tableActions.addColumn).onclick = () =>
    controls.action("addColumn", { row: 0, col: cols - 1 })
  button(tools, "addRow", tableActions.addRow).onclick = () =>
    controls.action("addRow", { row: rows - 1, col: 0 })

  function grip(axis: Axis, pos: Cell, number: number) {
    const handle = button(table.rows[pos.row].cells[pos.col], axis + "-handle",
      "Select or move " + axis + " " + number)
    // Keep Tab in the editor even in a table with thousands of rows.
    handle.tabIndex = -1
    handle.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      controls.select(axis, pos, event)
    }
    handle.onclick = event => {
      event.stopPropagation()
      if (!event.detail) controls.select(axis, pos)
    }
    handle.oncontextmenu = event => {
      controls.menu(event, axis, pos)
      if (event.defaultPrevented) event.stopPropagation()
    }
  }
  for (let col = 0; col < cols; col++) grip("column", { row: 0, col }, col + 1)
  for (let row = 0; row < rows; row++) grip("row", { row, col: 0 }, row + 1)
}

// Row and column rectangles stay ordered even beyond the viewport.
// Hit testing the actual layout also works over controls and outside the
// scroller, where elementFromPoint can return an unrelated element.
function firstAfter(count: number, after: (index: number) => boolean) {
  let lo = 0, hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (after(mid)) hi = mid
    else lo = mid + 1
  }
  return lo
}

export function closestCell(table: HTMLTableElement, x: number, y: number) {
  const rows = table.rows
  const row = firstAfter(rows.length, i => rows[i].getBoundingClientRect().bottom >= y)
  const cells = rows[row].cells, rtl = table.matches(":dir(rtl)")
  const col = firstAfter(cells.length, i => {
    const rect = cells[i].getBoundingClientRect()
    return rtl ? rect.left <= x : rect.right >= x
  })
  return { row, col }
}

export function moveGrip(table: HTMLTableElement, axis: Axis, start: PointerEvent, src: number, scroll: HTMLElement) {
  const grip = start.currentTarget as HTMLButtonElement
  const win = table.ownerDocument.defaultView!
  const byRow = axis === "row"
  const bar = table.ownerDocument.createElement("div")
  bar.className = "cm-lp-table-drop"
  const origin = grip.getBoundingClientRect()
  const offset = byRow ? origin.top + origin.height / 2 - start.clientY : origin.left + origin.width / 2 - start.clientX
  let pointer = start, dest = src, frame = 0, last = 0

  function paint() {
    const rect = table.getBoundingClientRect()
    const at = byRow ? pointer.clientY : pointer.clientX
    const center = at + offset
    const target = closestCell(table, byRow ? rect.left : center, byRow ? center : rect.top)
    dest = byRow ? target.row : target.col
    const original = grip.parentElement!.getBoundingClientRect()
    const position = byRow ? original.top : original.left
    const size = byRow ? original.height : original.width
    const min = byRow ? rect.top : rect.left, max = byRow ? rect.bottom : rect.right
    const delta = Math.min(max - size, Math.max(min, center - size / 2)) - position
    grip.style.translate = byRow ? "0 " + delta + "px" : delta + "px"
    grip.classList.add("cm-lp-moving")
    if (dest === src) { bar.remove(); return }
    const edge = (byRow ? table.rows[dest] : table.rows[0].cells[dest]).getBoundingClientRect()
    if (byRow) {
      const y = (src < dest ? edge.bottom : edge.top) - rect.top
      Object.assign(bar.style, { left: "0", width: "100%", height: "4px", top: y - 2 + "px" })
    } else {
      const after = (src < dest) !== table.matches(":dir(rtl)")
      const x = (after ? edge.right : edge.left) - rect.left
      Object.assign(bar.style, { top: "0", height: "100%", width: "4px", left: x - 2 + "px" })
    }
    if (!bar.parentNode) table.parentElement!.append(bar)
  }

  // Scroll a stationary drag at the edge as well. Limit elapsed time to
  // avoid a jump when the browser resumes a throttled animation frame.
  function step(now: number) {
    frame = 0
    const rect = scroll.getBoundingClientRect()
    const low = byRow ? rect.top : rect.left, high = byRow ? rect.bottom : rect.right
    const edge = Math.min((high - low) / 3, 16 * win.devicePixelRatio)
    const at = byRow ? pointer.clientY : pointer.clientX
    const distance = Math.min(0, at - low - edge) + Math.max(0, at - high + edge)
    if (!distance || edge <= 0) return
    const key = byRow ? "scrollTop" : "scrollLeft"
    const before = scroll[key]
    const elapsed = last ? Math.min(50, now - last) : 1000 / 60
    scroll[key] += 2 * elapsed * distance / edge
    last = now
    if (scroll[key] !== before) {
      paint()
      frame = win.requestAnimationFrame(step)
    }
  }

  return {
    get destination() { return dest },
    move(event: PointerEvent) {
      if (pointer === start && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 5) return
      pointer = event
      paint()
      if (!frame) {
        last = 0
        frame = win.requestAnimationFrame(step)
      }
    },
    clear() {
      win.cancelAnimationFrame(frame)
      bar.remove()
      grip.style.translate = ""
      grip.classList.remove("cm-lp-moving")
    },
  }
}
