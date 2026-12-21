// Time the state/model layer in isolation from browser layout and startup.
import assert from "node:assert/strict"
import { EditorState } from "@codemirror/state"
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language"
import { Direction } from "@codemirror/view"
import { core } from "pickaxe-md/core"
import { syntaxMovement } from "../dist/syntax-motion.js"
import { tableModel } from "../dist/table-model.js"

let sink = 0
function bench(label, prepare, run, repeat = 1) {
  const values = []
  for (let n = 0; n < 17; n++) {
    prepare(n)
    const start = performance.now()
    for (let i = 0; i < repeat; i++) sink += run(i)
    if (n >= 4) values.push((performance.now() - start) / repeat)
  }
  values.sort((a,b) => a - b)
  const median = values[6]
  console.log(label.padEnd(38), median.toFixed(4), "ms")
  return median
}

function parsed(state) {
  assert.ok(ensureSyntaxTree(state, state.doc.length, Infinity))
  const next = state.update({}).state
  assert.equal(syntaxTree(next).length, state.doc.length)
  return next
}

const right = syntaxMovement.find(k => k.mac === "Ctrl-ArrowRight").run
for (const n of [100, 1000, 5000]) {
  const doc = "paragraph **bold** *em* [link](https://a.com) and text\n\n".repeat(n) + "# Destination"
  let state = parsed(EditorState.create({ doc, extensions: core() }))
  const edit = i => {
    state = parsed(state.update({ changes: { from: 0, to: 1, insert: i % 2 ? "p" : "P" } }).state)
  }
  let head
  const jump = () => {
    right({ state, textDirectionAt: () => Direction.LTR, dispatch(spec) { head = spec.selection.main.head } })
    return head
  }
  const first = bench("Jump after edit / " + n + " paragraphs", edit, jump)
  assert.ok(first < 15, "A nearby jump should not scan all paragraphs")
  assert.equal(head, doc.indexOf("bold"))
  bench("Repeat jump / " + n + " paragraphs", () => {}, jump, 50)
}

for (const n of [100, 1000, 5000]) {
  let state = parsed(EditorState.create({ doc: "top\n\n" + "***\n\nbody\n\n".repeat(n), extensions: core() }))
  const crossing = bench("Cross boundary / " + n + " rules", () => {}, i => {
    state = state.update({ selection: { anchor: i % 2 ? 0 : 6 } }).state
    return state.selection.main.head
  }, 4)
  assert.ok(crossing < 0.8, "Crossing one rule should not rebuild distant rules")
}
for (const n of [100, 1000, 10000]) {
  const row = "| name | 123 | some text | other | last |"
  const raw = [row, "| ---- | --- | --------- | ----- | ---- |", ...Array(n).fill(row)].join("\n")
  const model = tableModel(raw), cell = { row: n, col: 3 }
  const offset = bench("Last row offset / " + n + " rows", () => {}, i => model.offset(cell, i % 5), 30)
  assert.ok(offset < 0.1, "Repeated lookups should reuse the row index")
  assert.equal(model.offset(cell, 0), raw.lastIndexOf("other"))
  let text = raw
  const edit = bench("Edit last row / " + n + " rows", () => {}, i => {
    const value = i % 2 ? "other" : "oth"
    text = model.editCell(text, cell, value).text
    return text.length
  }, 10)
  assert.ok(edit < 0.9, "Single-row editing should not rebuild all rows")
  assert.equal(text, raw)
}
assert.ok(sink > 0)
