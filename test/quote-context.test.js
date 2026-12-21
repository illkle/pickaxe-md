import assert from "node:assert/strict"
import { test } from "node:test"
import { Text } from "@codemirror/state"
import { parser } from "@lezer/markdown"
import { coreSyntax } from "../dist/syntax.js"
import { quoteLine } from "../dist/quote-context.js"

const markdown = parser.configure(coreSyntax)

function read(doc) {
  const tree = markdown.parse(doc.toString())
  return number => quoteLine(doc, tree, doc.line(number))
}

test("a cold viewport finds a faraway quote across shared text subtrees", () => {
  const middle = 2112, tail = 4098
  const doc = Text.of(["> > start", ...Array(4096).fill("a 2.0 > b"), "end", "> next"])
  const view = read(doc)
  assert.deepEqual(view(tail), { depth: 2, next: 2, start: 0 })
  assert.equal(view(tail + 1).start, 0)
  assert.equal(view(middle - 1).depth, 2)

  for (const [marker, depth] of [["", 0], ["  ", 0], ["# Title", 0], ["- item", 0], ["  2. item", 0],
    ["***", 2], ["- - -", 2], ["> level", 1], ["  -", 2]]) {
    const row = doc.line(middle)
    const changed = doc.replace(row.from, row.to, Text.of([marker]))
    const lookup = read(changed)
    assert.equal(lookup(tail).depth, depth, marker)
    assert.equal(lookup(middle - 1).depth, 2, marker)
    assert.equal(lookup(tail + 1).start, depth ? 0 : changed.line(tail + 1).from, marker)
  }
  assert.equal(view(tail).depth, 2)
})

test("sparse and consecutive lookups agree across interrupted quotes and HTML", () => {
  const examples = ["> > ## title", "> <div>", "   - item", "---", "  > child", "</div>", "  - list",
    "  > resumed", "  # title", "plain", "> [!tip] New", "text", "~~", ">", "1) item", "> end"]
  const doc = Text.of([...examples, ...Array(500).fill("ordinary"), ...examples])
  const sequential = read(doc), scattered = read(doc)
  const expected = Array.from({ length: doc.lines }, (_, i) => sequential(i + 1))
  for (let i = doc.lines; i > 0; i--) assert.deepEqual(scattered(i), expected[i - 1], String(i))
})
