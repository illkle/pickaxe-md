import assert from "node:assert/strict"
import { test } from "node:test"
import { EditorState } from "@codemirror/state"
import { Direction } from "@codemirror/view"
import { syntaxTree, ensureSyntaxTree } from "@codemirror/language"
import { core } from "pickaxe-md/core"
import { findReference, internalLinks, parseReference } from "pickaxe-md/internal"
import { syntaxMovement } from "../dist/syntax-motion.js"

function jump(state, forward, extend = false) {
  const cmd = syntaxMovement[Number(forward)]
  let selected
  const view = { state, textDirectionAt: () => Direction.LTR, dispatch(spec) { selected = spec.selection.main } }
  assert.ok((extend ? cmd.shift : cmd.run)(view))
  return selected
}

const filler = "A plain paragraph\n\n".repeat(1500)
const extensions = core({ features: [internalLinks()] })

test("local heading paths and block references work before background parsing reaches their targets", () => {
  const doc = "[[#Part#Target]]\n\n" + filler + "# Part\n\n## Target\n\nBody ^note"
  for (const [ref, target] of [["#Part#Target", "## Target"], ["#^note", "^note"]]) {
    const state = EditorState.create({ doc, extensions })
    assert.ok(syntaxTree(state).length < doc.indexOf(target))
    assert.equal(findReference(state, parseReference(ref)), doc.indexOf(target))
    assert.equal(findReference(state, parseReference("#Missing")), undefined)
  }
})

test("syntax jumps cross unparsed prose in both directions and preserve the anchor", () => {
  const doc = "**first**\n\n" + filler + "**last**"
  const first = doc.indexOf("\n"), last = doc.lastIndexOf("**last")
  for (const [anchor, forward, expected] of [[first, true, last + 2], [last, false, first - 2]]) {
    const state = EditorState.create({ doc, extensions, selection: { anchor } })
    assert.ok(syntaxTree(state).length < last)
    assert.equal(jump(state, forward).head, expected)
    const selection = jump(state, forward, true)
    assert.deepEqual([selection.anchor, selection.head], [anchor, expected])
  }
})

test("a syntax window never cuts through a large quote, list or fence", () => {
  for (const line of ["> **word**", "- **word**", "plain **word**"]) {
    const body = (line + "\n").repeat(480)
    const doc = filler + body + "\n```\n" + body + "```\n\n**tail**"
    let state = EditorState.create({ doc, extensions })
    ensureSyntaxTree(state, doc.length, Infinity)
    state = state.update({}).state
    for (const offset of [1, 200, 400]) {
      const row = filler.length + offset * (line.length + 1)
      const anchor = row + line.indexOf("word")
      assert.equal(jump(state.update({ selection: { anchor } }).state, true).head, anchor + 4)
      const code = anchor + body.length + 5
      assert.equal(jump(state.update({ selection: { anchor: code } }).state, true).head, code + 6)
    }
  }
})
