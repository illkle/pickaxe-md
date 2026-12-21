import assert from "node:assert/strict"
import { test } from "node:test"
import { TreeFragment } from "@lezer/common"
import { EditorState } from "@codemirror/state"
import { language } from "@codemirror/language"
import { core } from "pickaxe-md/core"
import { footnotes } from "pickaxe-md/footnotes"

const parser = EditorState.create({ extensions: core({ features: [footnotes] }) }).facet(language).parser

function snapshot(tree) {
  const values = []
  tree.iterate({ enter({ name, from, to }) { values.push([name, from, to]) } })
  return values
}

test("changing a block marker invalidates the dependent indentation, even past a Setext underline", () => {
  const before = "preface\n\n".repeat(32)
  const after = "\n    **strong**\n\ttext\n\n## Outside\n" + "content\n".repeat(32)
  for (const [prefix, replacement] of [["# ", ""], ["<hr>", "# "], ["> ", "# "], ["[id]: ", "## "], ["[^id]: ", ""]]) {
    for (const title of ["x", "word".repeat(128)]) for (const underline of ["", "\n---", "\n===", "\n\n"]) {
      for (const [a, b] of [[prefix, replacement], [replacement, prefix]]) {
        const rest = title + underline + after
        const original = TreeFragment.addTree(parser.parse(before + a + rest))
        const unchanged = TreeFragment.applyChanges(original, [{
          fromA: before.length, toA: before.length + a.length, fromB: before.length, toB: before.length + b.length,
        }])
        const doc = before + b + rest
        const incremental = parser.parse(doc, unchanged)
        assert.deepEqual(snapshot(incremental), snapshot(parser.parse(doc)), JSON.stringify([a, b, underline]))
      }
    }
  }
})

test("interleaved parses keep the previous line of their own document", () => {
  const suffix = "\n    **body**\n\tand *more*"
  const code = parser.startParse("# title" + suffix)
  const text = parser.startParse("> title" + suffix)
  let a, b
  while (!a || !b) {
    a ??= code.advance()
    b ??= text.advance()
  }
  assert.ok(a.topNode.getChild("CodeBlock"))
  assert.match(b.toString(), /StrongEmphasis/)
  assert.equal(b.topNode.getChild("CodeBlock"), null)
})

test("edits to a lazy list row or a distant comment closer cannot reuse stale following blocks", () => {
  const before = "## Before\n\n".repeat(12), after = "\n\nparagraph\n".repeat(16)
  const items = ["- parent\n", "123. parent\n", "- parent\n  - nested\n"].map(start =>
    [start, "  ", "", "child\n\n\t**next**\nAfter"])
  const comments = ["# title ", "[id]: ", "[^note]: ", "- [ ] ", ""].map(prefix =>
    [prefix + "<!--one--><!--two\n*literal*\n\n    end", "-->", "", " **after**\nend"])
  for (const [prefix, oldText, newText, rest] of items.concat(comments)) {
    for (const [remove, insert] of [[oldText, newText], [newText, oldText]]) {
      const left = before + prefix, right = rest + after
      const old = parser.parse(left + remove + right)
      const fragments = TreeFragment.applyChanges(TreeFragment.addTree(old), [{
        fromA: left.length, toA: left.length + remove.length,
        fromB: left.length, toB: left.length + insert.length,
      }], 0)
      const doc = left + insert + right
      assert.deepEqual(snapshot(parser.parse(doc, fragments)), snapshot(parser.parse(doc)), prefix)
    }
  }
})
