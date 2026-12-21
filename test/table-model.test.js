import { test } from "node:test"
import assert from "node:assert/strict"
import { parser } from "@lezer/markdown"
import { coreSyntax } from "../dist/syntax.js"
import { tableSyntax } from "../dist/table-syntax.js"
import { bounds, cellText, tableModel, withinTableLimit } from "../dist/table-model.js"
import { markdown, parseCells, parseText } from "../dist/table-clipboard.js"

test("cell edits retain outer pipes, whitespace, unknown markup and escaped separators", () => {
  const raw = " A | B | C  \n :- | :-: | -: \n a | [[n\\|label]] | ![[asset.png\\|100]] \n| b || {{unknown}} |"
  const model = tableModel(raw)
  assert.equal(model.serialize(), raw)
  assert.deepEqual([0,1,2].map(model.alignment), ["left","center","right"])
  for (const value of ["Z","Z ","Z |","Z | x"]) model.write(1,0,value)
  assert.equal(model.serialize(), raw.replace(" a ", " Z \\| x "))
  assert.deepEqual(tableModel(model.serialize()).rows.map(r => r.values.length), [3,3,3])
})

test("sort keeps columns paired with their alignment and follows the selected cell", () => {
  const raw = "| Z | X | Y |\n| :-- | --: | :-: |\n| 10 | a | b |\n| 2 | c | d |"
  const model = tableModel(raw)
  assert.deepEqual(model.edit("columnsAscending", 0, 0), {row:0, col:2})
  assert.equal(model.serialize(), "| X | Y | Z |\n| --: | :-: | :-- |\n| a | b | 10 |\n| c | d | 2 |")
  const numbers = tableModel(raw)
  assert.deepEqual(numbers.edit("ascending",1,0), {row:2,col:0})
  assert.ok(numbers.serialize().endsWith("| 2 | c | d |\n| 10 | a | b |"))
})

test("removing a column from a borderless table leaves valid delimiters", () => {
  const model = tableModel("A|B\n---|---\n1|2")
  model.edit("removeColumn", 1, 0)
  assert.equal(model.serialize(), "|B|\n|---|\n|2|")
})

const source = "| Name | Qty | Ref |\n| :--- | ---: | :---: |\n| **B** | 2 | [[Compare\\|Link]] |\n| A | 10 | |"
const full = { top: 0, bottom: 2, left: 0, right: 2 }

test("header moves and duplicates keep one separator and leave unrelated source intact", () => {
  for (const [command, row, col, reverse, target] of [
    ["addRowAbove", 0, 0, "removeRow", { row: 0, col: 0 }],
    ["addColumnBefore", 0, 0, "removeColumn", { row: 0, col: 0 }],
    ["duplicateRow", 0, 1, "removeRow", { row: 1, col: 1 }],
    ["duplicateColumn", 1, 2, "removeColumn", { row: 1, col: 3 }],
    ["up", 1, 1, "down", { row: 0, col: 1 }],
    ["right", 2, 1, "left", { row: 2, col: 2 }],
  ]) {
    const model = tableModel(source)
    assert.deepEqual(model.edit(command, row, col), target)
    const result = model.serialize()
    assert.notEqual(result, source)
    assert.match(result.split("\n")[1], /^[:\s|-]+$/)
    const next = tableModel(result)
    next.edit(reverse, target.row, target.col)
    assert.equal(next.serialize(), source, command)
  }
  const last = tableModel("| A |\n| --- |\n| B |")
  last.edit("removeColumn", 0, 0)
  assert.equal(last.serialize(), "")
})

test("select, clear or remove rectangular rows and columns, including the header", () => {
  const model = tableModel(source)
  model.remove(bounds({row: 2, col: 1}, {row: 1, col: 0}))
  assert.equal(model.serialize(), "| Name | Qty | Ref |\n| :--- | ---: | :---: |\n|  |  | [[Compare\\|Link]] |\n|  |  | |")
  const columns = tableModel(source)
  columns.remove({ ...full, right: 1 })
  assert.equal(columns.serialize(), "| Ref |\n| :---: |\n| [[Compare\\|Link]] |\n| |")
  const rows = tableModel(source)
  rows.remove({ ...full, bottom: 0 })
  assert.match(rows.serialize(), /^\| \*\*B\*\* \| 2 \| \[\[Compare\\\|Link\]\] \|\n\| :--- /)
  const clear = tableModel(source)
  clear.remove(full, true)
  assert.equal(clear.rows.length, 3)
  assert.equal(clear.width, 3)
  clear.remove(full)
  assert.equal(clear.serialize(), "")
})

test("Markdown, tab-separated values and native table data round-trip safely", () => {
  const model = tableModel(source)
  const data = model.read(full)
  assert.equal(markdown(data), "| Name  | Qty |        Ref        |\n| :---- | --: | :---------------: |\n| **B** |   2 | [[Compare\\|Link]] |\n| A     |  10 |                   |")
  assert.deepEqual(parseText(markdown(data)), data)
  const structured = value => parseCells({ getData: type => type === "obsidian/table" ? value : "" })
  assert.deepEqual(structured(JSON.stringify(data)), data)
  for (const invalid of ["{", "null", "{}", '{"rows":[[]],"alignment":[]}', '{"rows":[[1]],"alignment":[null]}',
    '{"rows":[["a"]],"alignment":["bad"]}', '{"rows":[["a","b"]],"alignment":[null]}']) {
    assert.equal(structured(invalid), undefined)
  }
  assert.equal(parseText("just text"), undefined)
  assert.equal(parseText("x\ty\nz"), undefined)
  const tab = parseText("a|b\tc\r\nd\te\r\n")
  assert.deepEqual(tab, { rows: [["a\\|b", "c"], ["d", "e"]], alignment: [null, null] })
  assert.deepEqual(model.paste({ row: 2, col: 2 }, tab), { row: 3, col: 3 })
  const reparsed = tableModel(model.serialize())
  assert.equal(reparsed.rows.length, 4)
  assert.equal(reparsed.width, 4)
  assert.equal(reparsed.read({ top: 2, bottom: 3, left: 2, right: 3 }).rows[0][0], "a\\|b")
  assert.equal(reparsed.alignment(2), "center")
})

test("cell offsets map across pipes, soft breaks, Unicode and repeated typing", () => {
  const model = tableModel(source)
  const cell = { row: 1, col: 2 }
  const text = "[[Compare|Link]]\n🙂"
  model.write(1, 2, text)
  const raw = model.serialize()
  assert.equal(cellText(model.rows[1].values[2]), text)
  const from = model.offset(cell, 0)
  assert.equal(raw.slice(from, model.offset(cell, text.length)), "[[Compare\\|Link]]<br>🙂")
  assert.equal(raw[model.offset(cell, 10)], "L")
  assert.equal(model.offset(cell, text.length), raw.indexOf("🙂") + 2)
  const plain = tableModel("A|B\n---|---\n1|2")
  plain.write(1, 0, "")
  plain.write(1, 1, "")
  assert.deepEqual(tableModel(plain.serialize()).rows.map(r => r.values.length), [2,2])
})

test("cell offsets decode only bare breaks outside backticks", () => {
  const values = [
    ["one<br/>two", "one<br/>two"], ["one<br />two", "one<br />two"],
    ["x<Br>y", "x\ny"], ["x`foo<br>bar`y", "x`foo<br>bar`y"],
    ["a``<br>``<br>b", "a``<br>``\nb"], ["`x<br>y", "`x\ny"],
    ["`x\\|y<br>`<BR>[[a\\|b]]", "`x|y<br>`\n[[a|b]]"],
  ]
  for (const [raw, decoded] of values) {
    const model = tableModel("| A | B |\n|---|---|\n| " + raw + " | b |")
    assert.equal(cellText(raw), decoded)
    const cell = { row: 1, col: 0 }
    const start = model.offset(cell, 0)
    for (let at = 0; at <= decoded.length; at++) {
      const col = model.offset(cell, at) - start + 2
      assert.deepEqual(model.locate(2, col, col), { pos: cell, anchor: at, head: at }, raw)
    }
  }
})

test("a terminal backslash never escapes the next cell or duplicates itself", () => {
  for (const row of ["| v | w |", "|v|w|", "v|w"]) for (let n = 1; n <= 4; n++) {
    const raw = row.startsWith("|") ? "|A|B|\n|---|---|\n" : "A|B\n---|---\n"
    const model = tableModel(raw + row)
    const text = "v" + "\\".repeat(n)
    model.write(1, 0, text)
    const again = tableModel(model.serialize())
    assert.deepEqual(again.rows[1].values.map(cellText), [text, "w"])
    assert.equal(model.offset({ row:1, col:0 }, text.length), model.serialize().indexOf("v") + text.length)
  }
  const model = tableModel("A|B\n---|---\nv|w\\")
  model.edit("left", 1, 1)
  assert.deepEqual(tableModel(model.serialize()).rows[1].values.map(cellText), ["w\\","v"])
})

test("short rows are virtual and a short alignment rule never loses a source cell", () => {
  const raw = "| A | B | raw |\n| --- | ---: |\n| c |\n| 1 | 2 | {{unknown}} |"
  const model = tableModel(raw)
  assert.equal(model.width, 3)
  assert.equal(model.serialize(), raw)
  assert.equal(model.offset({ row: 1, col: 2 }, 0), raw.indexOf("c |") + 2)
  assert.deepEqual(model.read(full).rows, [["A","B","raw"],["c","",""],["1","2","{{unknown}}"]])
  model.write(1,2,"new")
  assert.equal(model.serialize(), raw.replace("| c |", "| c |  | new |"))
  model.edit("alignCenter", 2, 2)
  assert.ok(model.serialize().includes("| --- | ---: | :---: |"))
  assert.equal(tableModel(model.serialize()).width, 3)
  model.edit("removeColumn", 2, 1)
  assert.equal(model.width, 2)
  assert.ok(model.serialize().endsWith("| 1 | {{unknown}} |"))
})

test("borderless rows and empty edge cells remain borderless while editing", () => {
  const model = tableModel("A|B\n---|---\n1|2")
  model.edit("addRow", 1, 0)
  model.write(0,0,"")
  model.write(1,1,"")
  assert.equal(model.serialize(), " |B\n---|---\n1| \n  |  ")
  const again = tableModel(model.serialize())
  assert.deepEqual(again.read({ ...full, right: 1 }).rows, [["","B"],["1",""],["",""]])
})

test("edits that could start a block keep every row and cell in one parseable table", () => {
  const language = parser.configure([coreSyntax, tableSyntax])
  const check = model => {
    const source = model.serialize()
    const block = language.parse(source).topNode.firstChild
    assert.equal(block?.name, "Table", source)
    assert.equal(block?.to, source.length, source)
    const area = { top:0, left:0, bottom:model.rows.length-1, right:model.width-1 }
    assert.deepEqual(tableModel(source).read(area), model.read(area), source)
  }
  const doc = "Title|B|C\n--|:--:|--:\n1|[[a\\|b]]|{{raw}}\n2|3|end\\"
  for (const text of ["- a", "1. a", "# test", "> quote", "~~~", "<p>", "%%x%%", " <br>", "    code"]) {
    for (const row of [0,1]) {
      const model = tableModel(doc)
      model.write(row, 0, text)
      check(model)
      assert.ok(model.serialize().includes("|[[a\\|b]]|{{raw}}"))
      assert.equal(cellText(model.rows[2].values[2]), "end\\")
    }
  }
  for (const [raw, command, row, column] of [
    ["A|B\n---|---\n1|2|", "up", 1, 0],
    ["|A|B|\n|---|---|\n|1|2", "removeRow", 0, 0],
    ["A|B\n---|---\n1|# heading", "left", 1, 1],
    ["A|B\n---|---\n1|", "addColumnBefore", 0, 0],
    ["%%hi%%|B\n---|---\n1|2", "duplicateRow", 0, 0],
    ["<small>x</small>|B\n---|---\n1|2", "addRowAbove", 0, 0],
  ]) {
    const model = tableModel(raw)
    model.edit(command, row, column)
    check(model)
  }
})

test("optional layout preserves raw cell contents and maps temporary leading spaces", () => {
  const model = tableModel("A|B|C\n--|:-:|--:\nя|🌿|[[n\\|название]]\n{{unknown}}|x<br>y|end\\")
  const data = model.read(full)
  model.align()
  const formatted = model.serialize()
  assert.equal(model.aligned(), true)
  assert.deepEqual(tableModel(formatted).read(full), data)
  model.align()
  assert.equal(model.serialize(), formatted)
  const pos = {row:1,col:2}, text = " a|б\nx "
  const previous = model.rows[1].values[2].length
  model.write(1,2,text)
  const leading = model.alignColumn(pos,text,previous)
  const start = model.serialize().indexOf(" a\\|б<br>x ")
  for (const [at, expected] of [[0,0],[1,1],[3,4],[4,5],[5,9],[7,11]])
    assert.equal(model.offset(pos,at,{text,leading}),start + expected)
  model.align()
  assert.equal(cellText(model.rows[1].values[2]),text.trim())
})

test("right aligning the first column of a borderless table keeps a parseable header", () => {
  const language = parser.configure([coreSyntax, tableSyntax])
  const model = tableModel("A|B\n---:|---\n1|2")
  model.write(1,0,"123456")
  model.alignColumn({row:1,col:0},"123456",5)
  const text = model.serialize()
  assert.equal(language.parse(text).topNode.firstChild?.name,"Table")
  assert.equal(tableModel(text).rows.length,2)
  assert.equal(cellText(tableModel(text).rows[0].values[1]),"B")
})

test("layout caps padding growth and the compact copy retains every cell", () => {
  const text = "x".repeat(50_000)
  const source = "| A |\n| :--: |\n| " + text + " |" + "\n| z |".repeat(400)
  const model = tableModel(source)
  model.align()
  assert.equal(model.serialize(),source)
  assert.equal(model.alignColumn({row:1,col:0},text,5),undefined)
  const data = model.read({top:0,bottom:model.rows.length-1,left:0,right:0})
  const compact = markdown(data)
  assert.ok(compact.length < 60_000)
  assert.deepEqual(parseText(compact),data)
})

test("pasting a wide rectangle grows short rows and preserves escaped edges", () => {
  const model = tableModel("A|B\n---|---\n1|end\\\n2|3")
  const cells = Array.from({length:5000},(_,i) => String(i))
  model.paste({row:2,col:1},{rows:[cells],alignment:cells.map(() => "center")})
  const parsed = tableModel(model.serialize())
  assert.equal(parsed.width,5001)
  assert.equal(parsed.getAlignment(5000),"center")
  assert.equal(cellText(parsed.rows[1].values[1]),"end\\")
  assert.equal(cellText(parsed.rows[2].values[5000]),"4999")
  assert.equal(parsed.rows[0].values.length,5001)
})

test("single-row patches and column reflow match a full rewrite, including offsets", () => {
  for (const raw of ["A | B\n--- | ---\nx | {{opaque}}\nz | tail",
    "| A | B |\n| :---: | ---: |\n| a | [[n\\|t]] |\n| short |"]) {
    for (const auto of [false, true]) {
      const fast = tableModel(raw), full = tableModel(raw)
      let source = raw
      for (const pos of [{ row: 1, col: 0 }, { row: 2, col: 1 }, { row: 0, col: 1 }]) {
        const { row, col } = pos
        let width = auto ? full.columnWidths({ left: col, right: col })[0] : 0
        for (const value of ["# Heading", "a", "ab", "a|b", "", "  ", "\n", "longer text\\", "🙂"]) {
          const edit = fast.editCell(source, pos, value, width)
          let leading = full.write(row, col, value)
          if (auto) {
            leading = full.alignColumn(pos, value, width)
            width = full.rows[row].values[col].length
          }
          assert.equal(edit.leading, leading)
          assert.equal(edit.text, full.serialize())
          if (edit.patch) {
            const { from, to, insert } = edit.patch
            assert.equal(source.slice(0, from) + insert + source.slice(to), edit.text)
            assert.ok(!insert.includes("\n"))
          }
          source = edit.text
          const input = { text: value, leading }
          assert.equal(fast.offset(pos, value.length, input), full.offset(pos, value.length, input))
        }
      }
    }
  }
})

test("typing within an aligned width only updates one row until the column grows", () => {
  const pos = { row: 1, col: 0 }
  const raw = "| abc | def |\n| --- | --- |\n| a   | b   |"
  const model = tableModel(raw)
  const first = model.editCell(raw, pos, "aa", 5)
  const next = model.editCell(first.text, pos, "abc", 5)
  assert.deepEqual(next.patch, { from: raw.lastIndexOf("\n") + 1, to: raw.length, insert: "| abc | b   |" })
  const grown = model.editCell(next.text, pos, "more", 5)
  assert.equal(grown.patch, undefined)
  assert.equal(grown.text, "| abc  | def |\n| ---- | --- |\n| more | b   |")
})

test("structural edits invalidate warmed positions and widths", () => {
  const model = tableModel("| A | B |\n| --- | --- |\n| x | long |\n| last | z |")
  function verify() {
    const fresh = tableModel(model.serialize())
    const area = { left: 0, right: model.width - 1 }
    assert.deepEqual(model.columnWidths(area), fresh.columnWidths(area))
    for (let row = 0; row < model.rows.length; row++) for (let col = 0; col < model.width; col++)
      assert.equal(model.offset({ row, col }, 0), fresh.offset({ row, col }, 0))
  }
  verify()
  model.write(0, 0, "title")
  verify()
  model.move("column", 0, 1)
  verify()
  model.edit("duplicateRow", 1, 0)
  verify()
  model.edit("alignCenter", 1, 0)
  verify()
  model.remove(bounds({ row: 1, col: 0 }, { row: 1, col: 1 }))
  verify()
  model.paste({ row: 1, col: 1 }, { rows: [["long value", "new"]], alignment: [null, null] })
  verify()
  model.align()
  verify()
})

test("grid limit includes virtual cells and discounts borders and escaped pipes", () => {
  const full = "| a | b |\n| - | - |" + "\n| a\\|b | c |".repeat(49_999)
  assert.ok(withinTableLimit(full))
  assert.ok(!withinTableLimit(full + "\n| x | y |"))
  assert.ok(!withinTableLimit(full.replace("| - | - |", "| - | - | - |")))
})
