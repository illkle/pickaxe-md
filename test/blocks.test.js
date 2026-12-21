import assert from "node:assert/strict"
import { test } from "node:test"
import { Compartment, EditorSelection, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { ensureSyntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import { core } from "pickaxe-md/core"
import { callouts } from "pickaxe-md/callouts"
import { htmlBlocks } from "pickaxe-md/html"
import { images } from "pickaxe-md/images"
import { tables } from "pickaxe-md/tables"

function setup(allow = () => true) {
  return [core({ features: [tables, images(() => undefined)] }), callouts, htmlBlocks(allow)]
}

// CodeMirror can yield after the initial parsing budget even for a short
// fixture on a busy machine. Compare states at the same parse frontier.
function complete(state) {
  if (syntaxTreeAvailable(state, state.doc.length)) return state
  assert.ok(ensureSyntaxTree(state, state.doc.length, 2000))
  return state.update({}).state
}

// Take a snapshot of the direct decorations, without requiring the blocks
// to be inside a particular browser viewport or resolving any assets.
function snapshot(state) {
  const ranges = []
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set === "function") continue
    set.between(0, state.doc.length, (from, to, { spec }) => {
      const w = spec.widget
      ranges.push([from, to, spec.class, spec.renderedLine, w?.raw, w?.selected, w?.data?.path,
        w?.label, w?.open, w?.from, w?.to])
    })
  }
  return ranges
}

test("moving through prose does not re-evaluate distant HTML providers", () => {
  let approvals = 0
  const doc = "Start here\n\n" + "with <b>HTML</b>\n\n".repeat(300)
  let state = EditorState.create({ doc, extensions: setup(() => { approvals++; return true }) })
  assert.ok(ensureSyntaxTree(state, doc.length, 2000))
  state = state.update({}).state
  const before = approvals
  assert.ok(before >= 300)
  for (let anchor = 0; anchor <= 10; anchor++)
    state = state.update({ selection: { anchor } }).state
  assert.equal(approvals, before)
  const anchor = doc.lastIndexOf("HTML")
  state = state.update({ selection: { anchor } }).state
  assert.equal(snapshot(state).filter(([, , cls]) => cls === "cm-lp-html-source").length, 1)
  assert.equal(state.sliceDoc(), doc)
})

test("incremental block ranges match a fresh parse across edits, nested blocks and reversed selections", () => {
  const extensions = setup()
  const block = "> [!info]+ Top\n> body\n> > [!tip]- Sub\n> > child\n\n" +
    "![pic](pic.png) <kbd>K</kbd> and <b>bold</b>\n\n" +
    "| A | B |\n| --- | --- |\n| one | two |\n\n"
  const doc = "before\n\n" + block.repeat(3) + "after"
  let state = EditorState.create({ doc, extensions })
  const check = spec => {
    state = complete(state.update(spec).state)
    const fresh = complete(EditorState.create({ doc: state.sliceDoc(), selection: state.selection, extensions }))
    assert.deepEqual(snapshot(state), snapshot(fresh))
  }
  const at = token => state.sliceDoc().indexOf(token)
  for (const token of ["before", "[!info]", "body", "child", "(pic", "<kbd>", "K</", "</kbd>", "bold", "| A", "one", "after"]) {
    check({ selection: { anchor: at(token) } })
    check({ selection: { anchor: state.doc.length, head: at(token) } })
  }
  check({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(at("bold"))]) })
  check({ changes: { from: 0, insert: "First\n\n" } })
  for (const [part, insert] of [["pic.png", "new.png"], ["info", "warning"], ["one", "three"], ["bold", "a b"]])
    check({ changes: { from: at(part), to: at(part) + part.length, insert } })
  check({ selection: { anchor: 0 } })
  check({ changes: { from: at("| A") - 1, to: at("| A") } })
  check({ changes: { from: at("| A"), insert: "\n" } })
  check({ changes: { from: at("</kbd>"), to: at("</kbd>") + 6 } })
  check({ changes: { from: at(" and "), insert: "</kbd>" } })
})

test("reused Markdown subtrees follow feature changes and edits far from the viewport", () => {
  const part = "**bold** [link](https://example.com) and inline code `x`\n\n"
  const prose = part.repeat(100)
  const raw = "> [!info] Details\n> body\n\n![pic](pic.png) <em>italics</em>\n\n" +
    "| A | B |\n| --- | --- |\n| a | b |\n\n"
  const doc = prose + raw + prose + raw + prose
  const optional = new Compartment(), base = core({ features: [tables, images(() => undefined)] })
  const blocks = [callouts, htmlBlocks(() => true)]
  let state = complete(EditorState.create({ doc, extensions: [base, optional.of([])] }))
  function check(spec, enabled = true) {
    state = complete(state.update(spec).state)
    const fresh = complete(EditorState.create({
      doc: state.doc, selection: state.selection, extensions: [base, enabled ? blocks : []],
    }))
    assert.deepEqual(snapshot(state), snapshot(fresh))
  }
  check({ changes: { from: 0, insert: "First\n\n" } }, false)
  check({ effects: optional.reconfigure(blocks) })
  check({ changes: { from: state.sliceDoc().indexOf("**bold**", prose.length * 2), insert: raw } })
  check({ changes: { from: 0, insert: "~~~\n" } })
  check({ changes: { from: 0, to: 4 } })
  check({ selection: { anchor: state.sliceDoc().lastIndexOf("italics") } })
  check({ effects: optional.reconfigure([]) }, false)
})

test("local decoration updates match a fresh render across distant tables and indented dividers", () => {
  const block = "text\n\n  ***\n\n| A | B |\n| --- | --- |\n| x | y |\n\n"
  const doc = block.repeat(110), extensions = setup()
  let state = complete(EditorState.create({ doc, extensions }))
  const end = doc.lastIndexOf("y"), start = doc.indexOf("A")
  const middle = block.length * 52
  const sorted = state => snapshot(state).map(range => JSON.stringify(range)).sort()
  for (const [anchor, head = anchor] of [[6], [8], [11], [middle], [middle + 7], [middle + 9],
      [start, end], [end, middle + 10], [end, middle + 6], [end], [0, doc.length], [0]]) {
    state = complete(state.update({ selection: { anchor, head } }).state)
    const fresh = complete(EditorState.create({ doc, selection: state.selection, extensions }))
    assert.deepEqual(sorted(state), sorted(fresh), "at " + anchor + " -> " + head)
  }
})
