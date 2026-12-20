export type TableAction = "addRow" | "removeRow" | "up" | "down" | "addColumn" | "removeColumn" |
  "columnsAscending" | "columnsDescending" | "left" | "right" | "alignLeft" | "alignCenter" | "alignRight" | "ascending" | "descending"

// Retain padding and optional outer pipes. Never split an escaped pipe, including
// the separator in a wiki alias. Work with the table's own slice, not the document.
function split(line: string) {
  const values: string[] = []
  let start = 0
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") { i++; continue }
    if (line[i] !== "|") continue
    values.push(line.slice(start, i))
    start = i + 1
  }
  values.push(line.slice(start))
  const before = values.length > 1 && !values[0].trim() ? values.shift() + "|" : ""
  const after = values.length > 1 && !values.at(-1)!.trim() ? "|" + values.pop() : ""
  return { before, values, after }
}

function escapePipes(value: string) {
  return value.replace(/\\.|\|/g, match => match === "|" ? "\\|" : match).replace(/(\\+)$/, end => end.length % 2 ? end + "\\" : end)
}

export function tableModel(raw: string) {
  const lines = raw.split("\n").map(split)
  const [header, separator, ...body] = lines
  const rows = [header, ...body]
  const width = header.values.length
  // Input events supply the entire cell. Reuse its original padding on each
  // keystroke so a space typed between words does not accumulate on the right.
  const originalCells = rows.map(row => row.values.slice())
  const alignment = (index: number) => {
    const cell = separator.values[index]?.trim() ?? ""
    return cell.endsWith(":") ? cell.startsWith(":") ? "center" : "right" : "left"
  }
  function fill(row: ReturnType<typeof split>) {
    while (row.values.length < width) row.values.push("  ")
  }
  function write(row: number, col: number, text: string) {
    const line = rows[row]
    fill(line)
    const original = originalCells[row][col] ?? ""
    const value = escapePipes(text)
    line.values[col] = original.trim() ? original.replace(/\S.*\S|\S/, () => value) : " " + value + " "
  }
  function edit(action: TableAction, r: number, c: number) {
    let row = r, col = c
    if (action === "addRow") {
      lines.splice(r + 2, 0, split("|" + "  |".repeat(width)))
      row++
    } else if (action === "removeRow" && r > 0) {
      lines.splice(r + 1, 1)
      row = Math.min(row, rows.length - 2)
    } else if (action === "up" || action === "down") {
      const dest = r + (action === "up" ? -1 : 1)
      if (r > 0 && dest > 0 && dest < rows.length) {
        lines.splice(dest + 1, 0, ...lines.splice(r + 1, 1))
        row = dest
      }
    } else if (action === "columnsAscending" || action === "columnsDescending") {
      const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
      const order = Array.from({ length: width }, (_, index) => index)
      const key = (i: number) => rows[r].values[i]?.trim() ?? ""
      order.sort((a, b) => compare.compare(key(a), key(b)) * (action === "columnsAscending" ? 1 : -1))
      for (const line of lines) line.values = order.map(i => line.values[i] ?? "  ")
      col = order.indexOf(c)
    } else if (action === "ascending" || action === "descending") {
      const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
      body.sort((a,b) => compare.compare(a.values[c]?.trim() ?? "", b.values[c]?.trim() ?? "") * (action === "ascending" ? 1 : -1))
      lines.splice(2, body.length, ...body)
      row = body.indexOf(rows[r]) + 1
    } else if (action.startsWith("align")) {
      separator.values[c] = separator.values[c].replace(/:?-+:?/, action === "alignCenter" ? ":---:" : action === "alignRight" ? "---:" : ":---")
    } else if (action === "addColumn" || (action === "removeColumn" && width > 1)) {
      for (const line of lines) {
        fill(line)
        if (action === "addColumn") line.values.splice(c + 1, 0, line === separator ? " --- " : "  ")
        else line.values.splice(c, 1)
        if (line.values.length === 1) { line.before ||= "|"; line.after ||= "|" }
      }
      col = action === "addColumn" ? c + 1 : Math.min(c, width - 2)
    } else if (action === "left" || action === "right") {
      const dest = c + (action === "left" ? -1 : 1)
      if (dest >= 0 && dest < width) {
        for (const line of lines) {
          fill(line)
          line.values.splice(dest, 0, ...line.values.splice(c, 1))
        }
        col = dest
      }
    }
    return { row, col }
  }
  const serialize = () => lines.map(l => l.before + l.values.join("|") + l.after).join("\n")
  return { rows, width, alignment, write, edit, serialize }
}
