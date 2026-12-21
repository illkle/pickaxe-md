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
      event.stopPropagation()
      controls.menu(event, axis, pos)
    }
  }
  for (let row = 0; row < rows; row++) grip("row", { row, col: 0 }, row + 1)
  for (let col = 0; col < cols; col++) grip("column", { row: 0, col }, col + 1)
}

export function moveGrip(table: HTMLTableElement, axis: Axis, start: PointerEvent) {
  const grip = start.currentTarget as HTMLButtonElement
  const byRow = axis === "row"
  const bar = table.ownerDocument.createElement("div")
  bar.className = "cm-lp-table-drop"
  grip.classList.add("cm-lp-moving")
  return {
    move(event: PointerEvent, src: number, dest: number) {
      const delta = byRow ? event.clientY - start.clientY : event.clientX - start.clientX
      grip.style.translate = byRow ? "0 " + delta + "px" : delta + "px"
      if (dest === src) { bar.remove(); return }
      const rect = table.getBoundingClientRect()
      const target = (byRow ? table.rows[dest] : table.rows[0].cells[dest]).getBoundingClientRect()
      if (byRow) {
        const y = (src < dest ? target.bottom : target.top) - rect.top
        Object.assign(bar.style, { left: "0", width: "100%", height: "4px", top: y - 2 + "px" })
      } else {
        const after = (src < dest) !== table.matches(":dir(rtl)")
        const x = (after ? target.right : target.left) - rect.left
        Object.assign(bar.style, { top: "0", height: "100%", width: "4px", left: x - 2 + "px" })
      }
      if (!bar.parentNode) table.parentElement!.append(bar)
    },
    clear() {
      bar.remove()
      grip.style.translate = ""
      grip.classList.remove("cm-lp-moving")
    },
  }
}
