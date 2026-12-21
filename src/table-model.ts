export type TableAction = "addRowAbove" | "addRow" | "duplicateRow" | "removeRow" | "up" | "down" |
  "addColumnBefore" | "addColumn" | "duplicateColumn" | "removeColumn" | "left" | "right" |
  "columnsAscending" | "columnsDescending" | "alignLeft" | "alignCenter" | "alignRight" | "ascending" | "descending"

export interface Cell { row: number, col: number }
export interface TableSelection { top: number, bottom: number, left: number, right: number }
export type Alignment = "left" | "center" | "right" | null
export interface TableData { rows: string[][], alignment: Alignment[] }

function padding(align: Alignment, space: number) {
  return align === "center" ? Math.floor(space / 2) : align === "right" ? space - 1 : 1
}

function padValue(text: string, align: Alignment, width: number) {
  const space = width - text.length
  const left = padding(align, space)
  return " ".repeat(left) + text + " ".repeat(space - left)
}

function padRule(align: Alignment, width: number) {
  const start = align === "left" || align === "center" ? " :" : " "
  const end = align === "right" || align === "center" ? ": " : " "
  return start + "-".repeat(width - start.length - end.length) + end
}

// A single long value in a tall table can otherwise turn a small note
// into gigabytes of padding. Retain all values and skip alignment there.
function layout({ rows, alignment }: TableData, sourceWidths?: readonly number[]) {
  const widths = sourceWidths ?? alignment.map((_, c) => rows.reduce((width, row) => Math.max(width, row[c].length + 2), 5))
  if (widths.reduce((sum, w) => sum + w, 0) * (rows.length + 1) > 16 * 1024 * 1024) return
  const lines = rows.map(row => row.map((text, c) => padValue(text, alignment[c], widths[c])))
  const separator = alignment.map((align, c) => padRule(align, widths[c]))
  return { lines, separator }
}

export function markdown(data: TableData, sourceWidths?: readonly number[]) {
  const aligned = layout(data, sourceWidths)
  const rows = aligned?.lines ?? data.rows.map(row => row.map(value => " " + value + " "))
  rows.splice(1, 0, aligned?.separator ?? data.alignment.map(align => " " + delimiter(align) + " "))
  return rows.map(values => "|" + values.join("|") + "|").join("\n")
}

export function bounds(a: Cell, b = a): TableSelection {
  return { top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col), right: Math.max(a.col, b.col) }
}

// Retain padding and optional outer pipes. Never split an escaped pipe, including
// the separator in a wiki alias. Work with the table's own slice, not the document.
export function splitTableRow(line: string) {
  const values: string[] = []
  let start = 0
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") { i++; continue }
    if (line[i] !== "|") continue
    values.push(line.slice(start, i))
    start = i + 1
  }
  values.push(line.slice(start))
  // Whitespace alone is a real (empty) outer cell in a borderless row.
  const before = values.length > 1 && !values[0] ? values.shift() + "|" : ""
  const tail = values.at(-1) ?? ""
  const after = values.length > 1 && (before ? !tail.trim() : !tail) ? "|" + values.pop() : ""
  return { before, values, after }
}

type Row = ReturnType<typeof splitTableRow>
const stringify = (line: Row) => line.before + line.values.join("|") + line.after

// These prefixes start independent Markdown blocks in a borderless body.
// Editing and parsing must agree about where a table ends.
export const startsBlock = /^\s*(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s|%%|`{3}|~{3}|<[a-z])/i

export function escapeCell(text: string) {
  return text.replace(/\r\n?|\n/g, "<br>").replace(/\\.|\|/g, match => match === "|" ? "\\|" : match)
}

// Only the exact <br> spelling (case-insensitive) becomes one position
// in the cell editor. Keep HTML variants and inline code editable verbatim.
// A pending backtick run protects breaks only once it has a closing run.
export function cellBreaks(text: string) {
  const positions: number[] = []
  if (!text.includes("<")) return positions
  let open = 0, pending = 0
  for (const token of text.matchAll(/`+|<br>/gi)) {
    if (token[0][0] === "<") positions.push(token.index)
    else {
      if (open) positions.length = pending
      open = Math.max(0, token[0].length - open)
      pending = positions.length
    }
  }
  return positions
}

export function cellText(raw: string) {
  const text = raw.trim().replace(/\\\|/g, "|")
  let result = "", start = 0
  for (const at of cellBreaks(text)) {
    result += text.slice(start, at) + "\n"
    start = at + 4
  }
  return result + text.slice(start)
}

// An escaped pipe and a soft break each occupy one position. A source
// caret inside either stays before it.
function cellStep(text: string, index: number, breaks: Set<number>) {
  return text[index] === "\\" && text[index + 1] === "|" ? 2 : breaks.has(index) ? 4 : 1
}

export function cellOffset(raw: string, offset: number) {
  const text = raw.trim(), breaks = new Set(cellBreaks(text))
  const end = Math.min(text.length, offset - (raw.length - raw.trimStart().length))
  let position = 0
  for (let i = 0; i < end;) {
    i += cellStep(text, i, breaks)
    if (i <= end) position++
  }
  return position
}

function delimiter(align: Alignment) {
  return align === "center" ? ":---:" : align === "right" ? "---:" : align === "left" ? ":---" : "---"
}

// Separate a final unpaired backslash from a following pipe with
// padding. Doubling the slash would change the editable cell value.
function padPipe(row: Row, index: number) {
  const value = row.values[index]
  if (!value?.endsWith("\\")) return
  let start = value.length - 1
  while (value[start - 1] === "\\") start--
  if ((value.length - start) % 2) row.values[index] += " "
}

// If an edit made an outer cell empty its separator would otherwise be parsed
// as an optional outer pipe on the next pass.
function protectEdges(line: Row, changed?: number) {
  const last = line.values.length - 1
  if (last < 0) return
  if (!last) {
    line.before ||= "|"
    line.after ||= "|"
  } else if (!line.before) {
    line.values[0] ||= " "
    line.values[last] ||= " "
  } else if (!line.values[last].trim()) line.after ||= "|"
  if (changed != null) {
    if (line.after || changed < last) padPipe(line, changed)
  } else {
    for (let i = 0; i <= last; i++) if (line.after || i < last) padPipe(line, i)
  }
}

// A changed table needs a size check even if its mounted grid can be
// reused. Count every pipe as a possible separator first. Only borderline
// cases need exact counts for escaped pipes and optional outer borders.
export function withinTableLimit(raw: string) {
  let rows = 0, columns = 1, widest = 1
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "|") widest = Math.max(widest, ++columns)
    else if (raw[i] === "\n") { rows++; columns = 1 }
  }
  // The number of newlines excludes the alignment row.
  if (rows * widest <= 100_000) return true
  return raw.split("\n").every(line => rows * splitTableRow(line).values.length <= 100_000)
}

export function tableModel(raw: string) {
  const [header, separator, ...body] = raw.split("\n").map(splitTableRow)
  const rows = [header, ...body]
  const lines = () => [rows[0], separator, ...rows.slice(1)]
  // Missing cells are virtual until edited. Even when the separator
  // is short, keep every source cell accessible without padding on focus.
  let columns = separator.values.length
  for (const row of rows) columns = Math.max(columns, row.values.length)
  // Row zero is followed by the delimiter, which has no editable cells.
  // Build offsets on demand and retain the prefix through the edited row.
  const starts = [0]
  const widths: (number | undefined)[] = []
  let alignedCell: { row: number, col: number, others: number, size: number } | undefined
  function rowStart(row: number) {
    while (starts.length <= row) {
      const i = starts.length
      starts.push(starts[i - 1] + stringify(rows[i - 1]).length + 1 +
        (i === 1 ? stringify(separator).length + 1 : 0))
    }
    return starts[row]
  }
  function invalidate() {
    starts.length = 1
    widths.length = 0
    alignedCell = undefined
  }
  const width = () => columns
  const getAlignment = (index: number): Alignment => {
    const cell = separator.values[index]?.trim() ?? ""
    return cell.endsWith(":") ? cell.startsWith(":") ? "center" : "right" : cell.startsWith(":") ? "left" : null
  }
  function fill(row: Row, count = width()) {
    if (row.values.length < count) padPipe(row, row.values.length - 1)
    while (row.values.length < count) row.values.push(row === separator ? " --- " : "  ")
  }
  // A move, a paste or ordinary typing can make a borderless first
  // cell start a heading, list, etc. Add only the pipes needed to keep
  // that content inside the grid. Preserve all existing cell strings.
  function needsBorder(row: Row) {
    const first = row.values[0]
    return !!row.before || startsBlock.test(first) ||
      row === rows[0] && (/^(?: {4}| *\t|\s*<[!/?])/.test(first) || !!row.after) ||
      !!row.after && !first.trim()
  }
  function keepGrid(changed?: Row) {
    if (separator.before || !rows.length || !(changed ? needsBorder(changed) : rows.some(needsBorder))) return
    invalidate()
    for (const row of lines()) {
      row.before = "|"
      row.after ||= "|"
      padPipe(row, row.values.length - 1)
    }
    rows[0].values = rows[0].values.map(value => value || " ")
  }
  // An input supplies the entire value on each change. Keep the original
  // padding separately, so a space typed at the end never accumulates.
  const original = new WeakMap<Row, Map<number, string>>()
  function write(r: number, c: number, text: string) {
    starts.length = Math.min(starts.length, r + 1)
    widths[c] = undefined
    alignedCell = undefined
    const line = rows[r]
    fill(line, c + 1)
    let cells = original.get(line)
    if (!cells) original.set(line, cells = new Map())
    if (!cells.has(c)) cells.set(c, line.values[c])
    const cell = cells.get(c)!
    const value = escapeCell(text)
    line.values[c] = cell.trim() ? cell.replace(/\S.*\S|\S/, () => value) : " " + value + " "
    if (!r && line.before && !line.values[c]) line.values[c] = " "
    protectEdges(line, c)
    keepGrid(line)
    return cell.trim() ? cell.length - cell.trimStart().length : 1
  }
  function setAlignment(c: number, align: Alignment) {
    fill(separator, c + 1)
    separator.values[c] = separator.values[c].replace(/:?-+:?/, delimiter(align))
  }
  function insertRow(index: number, copy?: Row) {
    const border = separator.before ? "|" : ""
    rows.splice(index, 0, copy ? { ...copy, values: copy.values.slice() } :
      { before: border, values: Array<string>(width()).fill("  "), after: border })
    // Inserting above or copying the header demotes it to a body row.
    if (!index || copy === rows[0]) keepGrid(rows[1])
  }
  function insertColumn(index: number, src: number, copy: boolean) {
    const count = columns++
    for (const line of lines()) {
      fill(line, count)
      line.values.splice(index, 0, copy || line === separator ? line.values[src] : "  ")
      protectEdges(line)
    }
    keepGrid()
  }
  function promoteHeader() {
    const row = rows[0]
    fill(row)
    // A bordered header must close even when the former body row
    // omitted its last pipe. Unpadded empty cells are body-only too.
    if (row.before) {
      row.after ||= "|"
      row.values = row.values.map(value => value || " ")
    }
    protectEdges(row)
    keepGrid()
  }
  function move(axis: "row" | "column", src: number, dest: number) {
    invalidate()
    if (src === dest || dest < 0 || dest >= (axis === "row" ? rows.length : width())) return
    if (axis === "row") {
      rows.splice(dest, 0, ...rows.splice(src, 1))
      promoteHeader()
    } else for (const line of lines()) {
      fill(line)
      line.values.splice(dest, 0, ...line.values.splice(src, 1))
      protectEdges(line)
    }
    if (axis === "column") keepGrid()
  }
  function remove(area: TableSelection, clearOnly = false) {
    invalidate()
    const { top, bottom, left, right } = area
    if (!clearOnly && left === 0 && right === width() - 1) {
      rows.splice(top, bottom - top + 1)
      if (rows.length) promoteHeader()
    } else if (!clearOnly && top === 0 && bottom === rows.length - 1) {
      const count = width()
      columns -= right - left + 1
      for (const line of lines()) {
        fill(line, count)
        line.values.splice(left, right - left + 1)
        protectEdges(line)
      }
      keepGrid()
    } else {
      for (let r = top; r <= bottom; r++) for (let c = left; c <= right; c++) write(r, c, "")
    }
  }
  function edit(action: TableAction, r: number, c: number, display?: (r: number, c: number) => string) {
    invalidate()
    let row = r, col = c
    const key = (i: number, j: number) => display?.(i,j) ?? rows[i].values[j]?.trim() ?? ""
    if (action === "addRow" || action === "addRowAbove" || action === "duplicateRow") {
      row = action === "addRowAbove" ? r : r + 1
      insertRow(row, action === "duplicateRow" ? rows[r] : undefined)
    } else if (action === "removeRow") {
      remove({ top: r, bottom: r, left: 0, right: width() - 1 })
      row = Math.max(0, r - 1)
    } else if (action === "up" || action === "down") {
      row = Math.max(0, Math.min(rows.length - 1, r + (action === "up" ? -1 : 1)))
      move("row", r, row)
    } else if (action === "columnsAscending" || action === "columnsDescending") {
      const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
      const order = Array.from({ length: width() }, (_, index) => index)
      order.sort((a, b) => compare.compare(key(r, a), key(r, b)) * (action === "columnsAscending" ? 1 : -1))
      for (const line of lines()) {
        fill(line)
        line.values = order.map(i => line.values[i] ?? "  ")
        protectEdges(line)
      }
      keepGrid()
      col = order.indexOf(c)
    } else if (action === "ascending" || action === "descending") {
      const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
      const order = rows.map((_, i) => i).slice(1)
      order.sort((a, b) => compare.compare(key(a, c), key(b, c)) * (action === "ascending" ? 1 : -1))
      const sorted = order.map(i => rows[i])
      sorted.forEach((value,i) => { rows[i + 1] = value })
      row = order.indexOf(r) + 1
    } else if (action.startsWith("align")) {
      setAlignment(c, action === "alignCenter" ? "center" : action === "alignRight" ? "right" : "left")
    } else if (action === "addColumn" || action === "addColumnBefore" || action === "duplicateColumn") {
      col = action === "addColumnBefore" ? c : c + 1
      insertColumn(col, c, action === "duplicateColumn")
    } else if (action === "removeColumn") {
      remove({ top: 0, bottom: rows.length - 1, left: c, right: c })
      col = Math.max(0, c - 1)
    } else if (action === "left" || action === "right") {
      col = Math.max(0, Math.min(width() - 1, c + (action === "left" ? -1 : 1)))
      move("column", c, col)
    }
    return { row, col }
  }
  function read({ top, bottom, left, right }: TableSelection): TableData {
    const columns = Array.from({ length: right - left + 1 }, (_, i) => left + i)
    return { rows: rows.slice(top, bottom + 1).map(row => columns.map(c => row.values[c]?.trim() ?? "")),
      alignment: columns.map(getAlignment) }
  }
  // Cell entry and structural commands may align the entire grid.
  function align(widths?: readonly number[]) {
    invalidate()
    if (!rows.length || !columns) return
    const data = read({ top: 0, bottom: rows.length - 1, left: 0, right: columns - 1 })
    const formatted = layout(data, widths)
    if (!formatted) return
    function replace(line: Row, values: string[]) {
      original.delete(line)
      line.values = values
      line.before = line.after = "|"
    }
    rows.forEach((row, r) => replace(row, formatted.lines[r]))
    replace(separator, formatted.separator)
  }
  // An edit changes only one column. The active value includes any
  // spaces being typed, independent of the alignment padding.
  const cleared = new WeakMap<Row, Set<number>>()
  function alignColumn({ row, col }: Cell, text: string, previousWidth: number) {
    const value = escapeCell(text), align = getAlignment(col)
    const values = rows.map((line, r) => row === r ? value : line.values[col]?.trim() ?? "")
    const others = values.reduce((width, v, r) => r === row ? width : Math.max(width, v.length + 2), 5)
    const size = Math.max(others, value.length + 2)
    if (size * (rows.length + 1) > 16 * 1024 * 1024) return
    invalidate()
    rows.forEach((line, i) => {
      if (line.values.length > col) line.values[col] = padValue(values[i], align, size)
    })
    if (size !== previousWidth)
      separator.values = Array.from({ length: columns }, (_, c) =>
        padRule(getAlignment(c), c === col ? size : columnWidths({ left: c, right: c })[0]))
    // Realigning the first column can indent a borderless header far
    // enough to turn it into a code block. Give it explicit pipes.
    if (!col) keepGrid()
    alignedCell = { row, col, others, size }
    return rememberPadding(row, col, value, size, align)
  }
  function rememberPadding(row: number, col: number, value: string, size: number, align: Alignment) {
    const line = rows[row]
    if (!cleared.has(line)) cleared.set(line, new Set())
    if (value) cleared.get(line)!.delete(col)
    else cleared.get(line)!.add(col)
    return padding(align, size - value.length)
  }
  // The caller holds the last committed source. Most keystrokes affect one
  // row. Only a border change or a column reflow needs a whole-grid diff.
  function editCell(source: string, pos: Cell, text: string, previousWidth = 0) {
    const { row, col } = pos, cached = alignedCell
    const from = rowStart(row), to = from + stringify(rows[row]).length
    const border = separator.before
    let leading = write(row, col, text)
    if (previousWidth) {
      const value = escapeCell(text)
      if (border && cached?.row === row && cached.col === col && cached.size === previousWidth &&
          Math.max(cached.others, value.length + 2) === previousWidth) {
        const align = getAlignment(col)
        rows[row].values[col] = padValue(value, align, previousWidth)
        leading = rememberPadding(row, col, value, previousWidth, align)
        alignedCell = cached
      } else {
        leading = alignColumn(pos, text, previousWidth) ?? leading
        return { text: serialize(), leading }
      }
    }
    if (border !== separator.before) return { text: serialize(), leading }
    const insert = stringify(rows[row])
    return { text: source.slice(0, from) + insert + source.slice(to), leading, patch: { from, to, insert } }
  }
  function paste({ row, col }: Cell, data: TableData) {
    invalidate()
    const oldWidth = width()
    const right = col + data.alignment.length - 1, bottom = row + data.rows.length - 1
    if (width() <= right) {
      // Grow a pasted rectangle once. Inserting a column at a time
      // would rescan every previous cell for each new column.
      columns = right + 1
      for (const line of lines()) {
        fill(line)
        protectEdges(line)
      }
      keepGrid()
    }
    while (rows.length <= bottom) insertRow(rows.length)
    for (let c = col; c <= right; c++) {
      if (!row || c >= oldWidth) setAlignment(c, data.alignment[c - col])
      for (let r = row; r <= bottom; r++) write(r, c, data.rows[r - row][c - col])
    }
    return { row: bottom, col: right }
  }
  // Map the cell editor's UTF-16 offsets to Markdown, including escaped pipes
  // and explicit line breaks. CodeMirror counts one position per line break.
  function offset({ row, col }: Cell, at: number, input?: { leading: number, text: string }) {
    const line = rows[row]
    let start = rowStart(row) + line.before.length
    if (col >= line.values.length) return start + line.values.join("|").length
    for (let c = 0; c < col; c++) start += line.values[c].length + 1
    if (input) return start + input.leading + escapeCell(input.text.slice(0, at)).length
    const raw = line.values[col] ?? ""
    if (!raw.trim() && raw.length >= 2 && cleared.get(line)?.has(col))
      return start + padding(getAlignment(col), raw.length)
    const leading = raw.length - raw.trimStart().length
    const text = raw.slice(leading), breaks = new Set(cellBreaks(text))
    let i = 0
    while (at-- > 0 && i < text.length) i += cellStep(text, i, breaks)
    return start + leading + i
  }
  // Map both endpoints together. A range crossing a delimiter belongs
  // to the note and must never be reduced to the contents of one cell.
  function locate(lineIndex: number, anchor: number, head: number) {
    if (lineIndex === 1) return
    const row = lineIndex ? lineIndex - 1 : 0
    const line = rows[row]
    if (!line) return
    let at = line.before.length
    for (const [col, raw] of line.values.entries()) {
      if (Math.min(anchor, head) >= at && Math.max(anchor, head) <= at + raw.length)
        return { pos: { row, col }, anchor: cellOffset(raw, anchor - at), head: cellOffset(raw, head - at) }
      at += raw.length + 1
    }
  }
  function columnWidths({ left, right }: Pick<TableSelection, "left" | "right">) {
    // A clipboard rectangle keeps the widths of its source columns,
    // including contents outside the copied rows.
    return Array.from({ length: right - left + 1 }, (_, c) =>
      widths[left + c] ??= rows.reduce((width, row) => Math.max(width, (row.values[left + c]?.trim().length ?? 0) + 2), 5))
  }
  function aligned() {
    if (separator.values.length !== columns) return false
    for (let col = 0; col < columns; col++) {
      const size = rows[0].values[col]?.length
      if (!size || size < 5) return false
      let longest = 3
      for (const row of rows) {
        const value = row.values[col]
        if (value?.length !== size) return false
        longest = Math.max(longest, value.trim().length)
      }
      if (size !== longest + 2) return false
    }
    return true
  }
  function serialize() { return rows.length && width() ? lines().map(stringify).join("\n") : "" }
  return { rows, get width() { return width() }, getAlignment, alignment: (c: number) => getAlignment(c) ?? "left",
    write, editCell, edit, move, remove, read, paste, offset, locate, aligned, align, alignColumn, columnWidths, serialize }
}
export type TableModel = ReturnType<typeof tableModel>
