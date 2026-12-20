import assert from "node:assert/strict"
import { after, test } from "node:test"
import { JSDOM } from "jsdom"
import { EditorState, EditorSelection, Compartment } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { history, undo } from "@codemirror/commands"
import { markdown } from "@codemirror/lang-markdown"
import { TaskList } from "@lezer/markdown"
import { livePreview, previewMode, setPreviewMode } from "pickaxe-md"
import { headings } from "pickaxe-md/headings"
import { inline } from "pickaxe-md/inline"
import { tasks } from "pickaxe-md/tasks"

const dom = new JSDOM("<!doctype html>", { pretendToBeVisual: true })
for (const key of ["window", "document", "MutationObserver", "Window"]) {
  globalThis[key] = dom.window[key]
}
after(() => dom.window.close())

function editor(t, doc, { features = [headings, inline, tasks], mode, extensions = [] } = {}) {
  const view = new EditorView({
    parent: document.body,
    doc,
    extensions: [
      markdown({ extensions: TaskList }),
      EditorState.allowMultipleSelections.of(true),
      livePreview({ features, mode }),
      extensions,
    ],
  })
  t.after(() => view.destroy())
  return view
}

function lines(view) {
  return Array.from(view.contentDOM.querySelectorAll(".cm-line"), line => line.textContent)
}

test("all ATX levels, closing hashes and nested emphasis, including at the end of the document", t => {
  const titles = Array.from({ length: 6 }, (_, i) => "#".repeat(i + 1) + "\t***title*** ###")
  const view = editor(t, ["", ...titles].join("\n"))
  assert.deepEqual(lines(view), ["", ...titles.map(() => "title")])
  for (let i = 1; i <= 6; i++) {
    const title = view.contentDOM.querySelector(".cm-lp-h" + i)
    assert.equal(title.textContent, "title")
    assert.equal(title.querySelector(".cm-lp-strong").textContent, "title")
    assert.equal(title.querySelector(".cm-lp-em").textContent, "title")
  }
})

test("independent features and Lezer delimiters, including literal code and escapes", t => {
  const doc = "\n# **A** _B_ ``c`d`` `**raw**` \\*raw\\*\n- [ ] todo"
  const onlyInline = editor(t, doc, { features: [inline] })
  assert.deepEqual(lines(onlyInline), ["", "# A B c`d **raw** \\*raw\\*", "- [ ] todo"])
  const onlyHeadings = editor(t, doc, { features: [headings] })
  assert.equal(lines(onlyHeadings)[1], doc.split("\n")[1].slice(2))
  const onlyTasks = editor(t, doc, { features: [tasks] })
  assert.equal(lines(onlyTasks)[1], doc.split("\n")[1])
  assert.ok(onlyTasks.contentDOM.querySelector("input"))
})

test("all selected lines reveal their source, even at line ends and with multiple cursors", t => {
  const doc = "# first\n**two**\n_three_\n`four`\n- [ ] five"
  const view = editor(t, doc)
  assert.deepEqual(lines(view), ["# first", "two", "three", "four", "-  five"])
  view.dispatch({ selection: EditorSelection.create([
    EditorSelection.range(doc.indexOf("two"), doc.indexOf("_three")),
    EditorSelection.cursor(doc.length),
  ]) })
  assert.deepEqual(lines(view), ["first", "**two**", "_three_", "four", "- [ ] five"])
  assert.equal(view.state.doc.toString(), doc)
})

test("Source is reversible, retains selection and never rewrites unknown Markdown or CRLF", t => {
  const doc = ["# Начало", "**bold** 😸", "{{plugin:  xyz}}  ", ":::custom",
    "![[note#заголовок|текст]]", "%%секрет%%", ":::", "- [X] OK", ""].join("\r\n")
  const view = editor(t, doc, { mode: "source", extensions: [EditorState.lineSeparator.of("\r\n"), history()] })
  assert.equal(previewMode(view.state), "source")
  assert.deepEqual(lines(view), doc.split("\r\n"))
  const original = view.state.doc
  view.dispatch({ selection: { anchor: 4 } })
  for (const mode of ["live", "source", "live"]) {
    view.dispatch({ effects: setPreviewMode.of(mode) })
    assert.equal(previewMode(view.state), mode)
    assert.equal(view.state.selection.main.head, 4)
    assert.equal(view.state.doc, original)
    assert.equal(view.state.sliceDoc(), doc)
    assert.equal(lines(view)[1], mode === "live" ? "bold 😸" : "**bold** 😸")
    assert.equal(!!view.contentDOM.querySelector("input"), mode === "live")
  }
  assert.equal(undo(view), false)
  view.dispatch({ changes: { from: 2, to: 8, insert: "Конец" } })
  assert.equal(view.state.sliceDoc(), doc.replace("Начало", "Конец"))
  assert.ok(undo(view))
  assert.equal(view.state.sliceDoc(), doc)
})

test("task click follows moved content and changes only the status, with undo", t => {
  const doc = "top\n- [X] first\n- [ ] **second** {{raw}}"
  const view = editor(t, doc, { extensions: history() })
  const boxes = () => view.contentDOM.querySelectorAll("input")
  assert.equal(boxes()[0].checked, true)
  assert.equal(boxes()[1].checked, false)
  view.dispatch({ changes: { from: 1, insert: "!!" } })
  const shifted = view.state.doc.toString()
  boxes()[1].click()
  assert.equal(view.state.doc.toString(), shifted.replace("[ ]", "[x]"))
  assert.equal(boxes()[1].checked, true)
  assert.ok(undo(view))
  assert.equal(view.state.doc.toString(), shifted)
  boxes()[0].click()
  assert.equal(view.state.doc.toString(), shifted.replace("[X]", "[ ]"))
})

test("read-only reconfiguration disables task editing", t => {
  const readOnly = new Compartment()
  const doc = "\n- [ ] keep"
  const view = editor(t, doc, { extensions: readOnly.of(EditorState.readOnly.of(false)) })
  view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(true)) })
  const box = view.contentDOM.querySelector("input")
  assert.equal(box.disabled, true)
  box.click()
  assert.equal(view.state.doc.toString(), doc)
})

test("unclosed syntax, empty headings, indented and fenced code stay literal", t => {
  const doc = "\n    # **code**\n\n~~~md\n# **code**\n- [x] task\n~~~\n#\n**unfinished"
  const view = editor(t, doc)
  assert.deepEqual(lines(view), doc.split("\n"))
  assert.equal(view.contentDOM.querySelector("input"), null)
})

test("editing either line of multiline emphasis exposes both delimiters", t => {
  const view = editor(t, "\n**one\ntwo**")
  assert.deepEqual(lines(view), ["", "one", "two"])
  view.dispatch({ selection: { anchor: view.state.doc.length } })
  assert.deepEqual(lines(view), ["", "**one", "two**"])
})

test("a rejected task transaction leaves the checkbox in sync with the document", t => {
  const doc = "\n- [ ] blocked"
  const view = editor(t, doc, { extensions: EditorState.changeFilter.of(() => false) })
  view.contentDOM.querySelector("input").click()
  assert.equal(view.state.doc.toString(), doc)
  assert.equal(view.contentDOM.querySelector("input").checked, false)
})
