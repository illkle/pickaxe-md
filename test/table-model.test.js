import { test } from "node:test"
import assert from "node:assert/strict"
import { tableModel } from "../dist/table-model.js"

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
