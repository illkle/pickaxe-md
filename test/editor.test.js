import assert from "node:assert/strict"
import { after, test } from "node:test"
import { JSDOM } from "jsdom"
import { EditorState, EditorSelection, Compartment } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { history, undo } from "@codemirror/commands"
import { markdown } from "@codemirror/lang-markdown"
import { forceParsing } from "@codemirror/language"
import { TaskList } from "@lezer/markdown"
import { livePreview, previewMode, setPreviewMode } from "pickaxe-md"
import { core, coreFeatures } from "pickaxe-md/core"
import { links } from "pickaxe-md/links"
import { internalLinks } from "pickaxe-md/internal"
import { lists } from "pickaxe-md/lists"
import { headings } from "pickaxe-md/headings"
import { inline } from "pickaxe-md/inline"
import { tasks } from "pickaxe-md/tasks"

const dom = new JSDOM("<!doctype html>", { pretendToBeVisual: true })
for (const key of ["window", "document", "MutationObserver", "Window"]) {
  globalThis[key] = dom.window[key]
}
after(() => dom.window.close())

// These tests read the DOM synchronously. Finish the small fixture even
// when CM yielded to its background parser on a busy machine.
function parsedView(t, view) {
  t.after(() => view.destroy())
  assert.ok(forceParsing(view, view.state.doc.length, 2000))
  return view
}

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
  return parsedView(t, view)
}

function lines(view) {
  return Array.from(view.contentDOM.querySelectorAll(".cm-line"), line => line.textContent)
}

test("all ATX levels, closing hashes and nested emphasis, including at the end of the document", t => {
  const titles = Array.from({ length: 6 }, (_, i) => "#".repeat(i + 1) + " ***title*** ###")
  const view = editor(t, ["", ...titles].join("\n"))
  assert.deepEqual(lines(view), ["", ...titles.map(() => "title ")])
  for (let i = 1; i <= 6; i++) {
    const title = view.contentDOM.querySelector(".cm-lp-h" + i)
    assert.equal(title.textContent, "title")
    assert.equal(title.querySelector(".cm-lp-strong").textContent, "title")
    assert.equal(title.querySelector(".cm-lp-em").textContent, "title")
  }
})

test("link features work with a host Markdown parser that accepts multiline links", t => {
  for (const [source, visible] of [
    ["[title](\nlocal.md)", "title(\nlocal.md)"],
    ["[title](url\n)", "title(url\n)"],
    ["[a\nb](url)", "[a\nb](url)"],
  ]) {
    const view = editor(t, "\n" + source, { features: [links(), internalLinks()] })
    assert.deepEqual(lines(view), ["", ...visible.split("\n")])
    view.dispatch({ selection: { anchor: 2 } })
    assert.deepEqual(lines(view), ["", ...source.split("\n")])
    assert.equal(view.state.sliceDoc(), "\n" + source)
  }
})

test("independent features and Lezer delimiters, including literal code and escapes", t => {
  const doc = "\n# **A** _B_ ``c`d`` `**raw**` \\*raw\\*\n- [ ] todo"
  const onlyInline = editor(t, doc, { features: [inline] })
  assert.deepEqual(lines(onlyInline), ["", "# A B c`d **raw** *raw*", "- [ ] todo"])
  const onlyHeadings = editor(t, doc, { features: [headings] })
  assert.equal(lines(onlyHeadings)[1], doc.split("\n")[1].slice(2))
  const onlyTasks = editor(t, doc, { features: [tasks] })
  assert.equal(lines(onlyTasks)[1], doc.split("\n")[1])
  assert.ok(onlyTasks.contentDOM.querySelector("input"))
})

test("touching inline spans reveal together until whitespace, even after shifting the paragraph", t => {
  const full = "**a**==b==~~c~~_d_`e`"
  const doc = "x\n\n" + full + " **separate**"
  const view = preset(t, doc)
  assert.equal(lines(view)[2], "abcde separate")
  const original = view.state.doc
  for (let pos = 3; pos <= 3 + full.length; pos++) {
    view.dispatch({ selection: { anchor: pos } })
    assert.equal(lines(view)[2], full + " separate")
    assert.equal(view.state.doc, original)
  }
  view.dispatch({ changes: { from: 0, insert: "lead\n" } })
  assert.equal(lines(view)[3], full + " separate")
  view.dispatch({ selection: { anchor: view.state.doc.length } })
  assert.equal(lines(view)[3], "abcde **separate**")
  assert.equal(view.state.sliceDoc(), "lead\n" + doc)
})

test("crossing styles reveal both boundaries, preserve their ranges and keep code literal", t => {
  for (const [source, preview, bold, italic] of [
    ["**one *two** three*", "one two three", "one two", "two three"],
    ["_one __two_ three__", "one two three", "two three", "one two"],
    ["**one***two*", "onetwo", "one", "two"],
    ["***both** italic*", "both italic", "both", "both italic"],
    ["*a _literal_ z*", "a _literal_ z", "", "a _literal_ z"],
    ["==a **b== c**", "a b c", "b c", ""],
    ["~~**a~~ *b** c*", "a b c", "a b", "b c"],
    ["**a %%comment%% b**", "a comment b", "a comment b", ""],
    ["**a `*raw*` z**", "a *raw* z", "a *raw* z", ""],
    ["**a \\*literal\\* z**", "a *literal* z", "a *literal* z", ""],
  ]) {
    const doc = "before\n" + source + "\nafter"
    const view = preset(t, doc)
    const styled = name => [...view.contentDOM.querySelectorAll(".cm-lp-" + name)].map(n => n.textContent).join("")
    assert.equal(lines(view)[1], preview, source)
    assert.equal(styled("strong"), bold, source)
    assert.equal(styled("em"), italic, source)
    for (let i = 0; i <= source.length; i++) {
      view.dispatch({ selection: { anchor: 7 + i } })
      assert.equal(lines(view)[1], source, source + " at " + i)
    }
    view.dispatch({ selection: { anchor: view.state.doc.length } })
    assert.equal(lines(view)[1], preview, source)
    view.dispatch({ effects: setPreviewMode.of("source") })
    assert.deepEqual(lines(view), doc.split("\n"))
    assert.equal(view.state.sliceDoc(), doc)
  }
})

test("opening and closing styles reveal separately across a soft line break", t => {
  const view = preset(t, "\n==a **b\nc== d**\n\nend")
  assert.deepEqual(lines(view), ["", "a b", "c d", "", "end"])
  view.dispatch({ selection: { anchor: 4 } })
  assert.deepEqual(lines(view).slice(1, 3), ["==a **b", "c d"])
  view.dispatch({ selection: { anchor: 10 } })
  assert.deepEqual(lines(view).slice(1, 3), ["a b", "c== d**"])
  view.dispatch({ selection: { anchor: 10, head: 4 } })
  assert.deepEqual(lines(view).slice(1, 3), ["==a **b", "c== d**"])
})

test("multiple selections reveal touched spans and leave task labels editable", t => {
  const doc = "# first\n**two**\n_three_\n`four`\n- [ ] five"
  const view = editor(t, doc)
  assert.deepEqual(lines(view), ["# first", "two", "three", "four", "-  five"])
  view.dispatch({ selection: EditorSelection.create([
    EditorSelection.range(doc.indexOf("two"), doc.indexOf("_three")),
    EditorSelection.cursor(doc.length),
  ]) })
  assert.deepEqual(lines(view), ["first", "**two**", "_three_", "four", "-  five"])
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

test("empty ATX headings keep visible markers across cursor moves and mode changes", t => {
  const markers = Array.from({ length: 6 }, (_, i) => "#".repeat(i + 1) + (i % 2 ? " " : ""))
  const doc = [...markers, "#######", "#tag", "\\#", "", "    #", "~~~", "#", "~~~"].join("\n")
  const view = editor(t, doc, { features: [headings] })
  for (const anchor of [0, doc.length]) {
    view.dispatch({ selection: { anchor } })
    const titles = [...view.contentDOM.querySelectorAll(".cm-lp-heading")]
    assert.deepEqual(titles.map(el => el.textContent), markers)
    assert.ok(titles.every((el, i) => el.classList.contains("cm-lp-h" + (i + 1))))
    assert.deepEqual(lines(view), doc.split("\n"))
  }
  view.dispatch({ effects: setPreviewMode.of("source") })
  assert.equal(view.contentDOM.querySelector(".cm-lp-heading"), null)
  assert.equal(view.state.sliceDoc(), doc)
})

test("unclosed syntax, indented and fenced code stay literal", t => {
  const doc = "\n    # **code**\n\n~~~md\n# **code**\n- [x] task\n~~~\n#\n**unfinished"
  const view = editor(t, doc)
  assert.deepEqual(lines(view), doc.split("\n"))
  assert.equal(view.contentDOM.querySelector("input"), null)
})

test("multiline emphasis exposes only the delimiters on selected lines", t => {
  const view = editor(t, "\n**one\ntwo**")
  assert.deepEqual(lines(view), ["", "one", "two"])
  view.dispatch({ selection: { anchor: view.state.doc.length } })
  assert.deepEqual(lines(view), ["", "one", "two**"])
  view.dispatch({ selection: { anchor: 3 } })
  assert.deepEqual(lines(view), ["", "**one", "two"])
  view.dispatch({ selection: { anchor: 3, head: 8 } })
  assert.deepEqual(lines(view), ["", "**one", "two**"])
})

test("a rejected task transaction leaves the checkbox in sync with the document", t => {
  const doc = "\n- [ ] blocked"
  const view = editor(t, doc, { extensions: EditorState.changeFilter.of(() => false) })
  view.contentDOM.querySelector("input").click()
  assert.equal(view.state.doc.toString(), doc)
  assert.equal(view.contentDOM.querySelector("input").checked, false)
})

test("core installs a Markdown parser, all basic features and a shared mode switch", t => {
  const doc = "\n# Plan\n\n- **write**\n  + _edit_\n  + [ ] `test`\n\n3) ship"
  const view = parsedView(t, new EditorView({ parent: document.body, doc, extensions: core({ mode: "source" }) }))
  assert.deepEqual(lines(view), doc.split("\n"))
  view.dispatch({ effects: setPreviewMode.of("live") })
  assert.equal(previewMode(view.state), "live")
  assert.deepEqual(lines(view), ["", "Plan", "", "- write", "  + edit", "   test", "", "3) ship"])
  assert.equal(view.contentDOM.querySelector(".cm-lp-number").textContent, "3)")
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-bullet").length, 2)
  view.contentDOM.querySelector(".cm-lp-task").click()
  assert.equal(view.state.sliceDoc(), doc.replace("[ ]", "[x]"))
  view.dispatch({ selection: { anchor: doc.indexOf("test") } })
  assert.equal(lines(view)[5], "   `test`")
  assert.ok(view.contentDOM.querySelector(".cm-lp-task"))
  view.dispatch({ selection: { anchor: doc.indexOf("[ ]") + 1 } })
  assert.equal(lines(view)[5], "  + [x] test")
  view.dispatch({ effects: setPreviewMode.of("source") })
  assert.deepEqual(lines(view), doc.replace("[ ]", "[x]").split("\n"))
})

test("standalone lists preserve numbering, reveal active markers and ignore code", t => {
  const doc = "\n* **raw**\n\n4. four\n5. five\n\n~~~\n- literal\n~~~"
  const view = editor(t, doc, { features: [lists] })
  assert.equal(lines(view)[1], "* **raw**")
  assert.equal(lines(view)[7], "- literal")
  assert.deepEqual(Array.from(view.contentDOM.querySelectorAll(".cm-lp-number"), n => n.textContent), ["4.", "5."])
  view.dispatch({ selection: { anchor: 1 } })
  assert.deepEqual(lines(view), doc.split("\n"))
  assert.equal(view.state.sliceDoc(), doc)
})

test("a list marker and brackets on different lines never become one task", t => {
  const doc = "\n-\n  [ ] on next line"
  const view = editor(t, doc, { features: coreFeatures })
  assert.deepEqual(lines(view), doc.split("\n"))
  assert.equal(view.contentDOM.querySelector(".cm-lp-task"), null)
})

function preset(t, doc, options = {}) {
  const view = new EditorView({ parent: document.body, doc, extensions: core(options) })
  return parsedView(t, view)
}

test("inline reveal is scoped to the span at each cursor and preserves its formatting", t => {
  const doc = "\n**bold** and *italic* then ~~strike~~ and ==🔵color==."
  const view = preset(t, doc)
  assert.equal(lines(view)[1], "bold and italic then strike and color.")
  assert.equal(view.contentDOM.querySelector(".cm-lp-highlight").style.getPropertyValue("--cm-lp-color"), "light-dark(#086ddd4d,#027aff4d)")
  view.dispatch({ selection: EditorSelection.create(["bold", "color"].map(word =>
    EditorSelection.cursor(doc.indexOf(word) + 1))) })
  assert.equal(lines(view)[1], "**bold** and italic then strike and ==🔵color==.")
  const strong = [...view.contentDOM.querySelectorAll(".cm-lp-strong")]
  assert.deepEqual(strong.map(el => el.textContent), ["**", "bold", "**"])
  assert.deepEqual(strong.map(el => el.classList.contains("cm-lp-mark")), [true, false, true])
  assert.equal(view.contentDOM.querySelector(".cm-lp-strike").textContent, "strike")
  view.dispatch({ effects: setPreviewMode.of("source") })
  assert.deepEqual(lines(view), doc.split("\n"))
  assert.equal(view.contentDOM.querySelector(".cm-lp-strong").textContent, "**bold**")
  assert.equal(view.state.sliceDoc(), doc)
})

test("comments remain editable across blank lines, with Markdown after the closing marker", t => {
  const doc = "\nBefore %%**literal**%% after\n%% block\n\n- [x] hidden\n# literal\n%% **visible**"
  const view = preset(t, doc)
  assert.equal(lines(view).at(-1), "%% visible")
  assert.equal(lines(view)[1], "Before %%literal%% after")
  assert.equal(view.contentDOM.querySelector(".cm-lp-comment .cm-lp-strong").textContent, "literal")
  assert.equal(view.contentDOM.querySelector(".cm-lp-comment .cm-lp-h1").textContent, "literal")
  assert.ok(view.contentDOM.querySelector(".cm-lp-comment .cm-lp-task").checked)
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-comment .cm-lp-strong").length, 1)
  view.dispatch({ selection: { anchor: doc.indexOf("literal") + 1 } })
  assert.equal(lines(view)[1], "Before %%**literal**%% after")
  const from = doc.indexOf("hidden")
  view.dispatch({ changes: { from, to: from + 6, insert: "editable" } })
  assert.equal(view.state.sliceDoc(), doc.replace("hidden", "editable"))
  assert.ok(undo(view))
  assert.equal(view.state.sliceDoc(), doc)
})

test("escaping, code and unfinished spans protect literal text", t => {
  const doc = "\n\\*raw\\* `==literal== #skip` ==open\n\n~~~md\n%%\n#test ~~strike~~\n~~~"
  const view = preset(t, doc)
  assert.equal(lines(view)[1], "*raw* ==literal== #skip open")
  assert.equal(view.contentDOM.querySelector(".cm-lp-highlight").textContent, "open")
  assert.equal(view.contentDOM.querySelector(".cm-lp-tag,.cm-lp-comment,.cm-lp-strike"), null)
  view.dispatch({ selection: { anchor: 2 } })
  assert.ok(lines(view)[1].startsWith("\\*raw\\*"))
  assert.equal(view.state.sliceDoc(), doc)
})

test("nested quotes, lazy continuation and dividers stay distinct from lists and Setext", t => {
  const doc = "\n> text\n> > inner\ncontinued\n\n---\n\n- list\n\nTitle\n---\n\n* * *"
  const view = preset(t, doc)
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-rule").length, 2)
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-bullet").length, 1)
  const quotes = view.contentDOM.querySelectorAll(".cm-lp-quote-row")
  assert.deepEqual([...quotes].map(q => q.textContent), ["> text", "> > inner", "continued"])
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-quote-hidden").length, 3)
  assert.deepEqual([...quotes].map(q => q.style.getPropertyValue("--cm-lp-inset")), ["0.875em", "1.75em", "1.75em"])
  assert.ok([...view.contentDOM.querySelectorAll(".cm-lp-quote")].some(n => n.textContent.includes("continued")))
  view.dispatch({ selection: { anchor: doc.indexOf("inner") } })
  const active = view.contentDOM.querySelector(".cm-lp-quote-row.cm-lp-quote-editing")
  assert.equal(active.textContent, "> > inner")
  assert.equal(active.querySelectorAll(".cm-lp-mark").length, 2)
  assert.equal(active.style.getPropertyValue("--cm-lp-inset"), "1.75em")
  view.dispatch({ selection: { anchor: doc.indexOf("continued") } })
  assert.equal(view.contentDOM.querySelector(".cm-lp-quote-editing"), null)
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-quote-row").length, 3)
  view.dispatch({ selection: { anchor: doc.indexOf("---") } })
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-rule").length, 1)
  assert.equal(view.state.sliceDoc(), doc)
})

test("a task requires one status unit and a separator, and undo restores the exact marker", t => {
  const doc = "\n- [?] first\n- [-] second\n- [⚑] third\n- [abc] skip\n- [🙂] skip\n- [ ]\n- [ ] \n\n[?] paragraph"
  const view = preset(t, doc)
  const boxes = () => [...view.contentDOM.querySelectorAll("input")]
  assert.deepEqual(boxes().map(b => b.checked), [true, true, true, false])
  boxes()[2].click()
  assert.equal(view.state.sliceDoc(), doc.replace("⚑", " "))
  assert.ok(undo(view))
  assert.equal(view.state.sliceDoc(), doc)
  boxes()[0].click()
  assert.equal(view.state.sliceDoc(), doc.replace("[?]", "[ ]"))
})

test("modifier clicks delegate tag searches and allowed external destinations to the host", t => {
  const events = []
  const doc = "\n#тег/one #1984 #📕 x#no [**label**](https://example.org/a#b) <https://example.org> [local](note.md) [bad](javascript:test)"
  const view = preset(t, doc, { onOpenLink: url => events.push(url), onTagClick: tag => events.push(tag) })
  const tags = view.contentDOM.querySelectorAll(".cm-lp-tag")
  assert.deepEqual([...tags].map(n => n.textContent), ["#тег/one", "#📕"])
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-link").length, 2)
  const click = node => node.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, ctrlKey: true }))
  click(tags[0])
  click(view.contentDOM.querySelector(".cm-lp-strong"))
  assert.deepEqual(events, ["тег/one", "https://example.org/a#b"])
  view.dispatch({ selection: { anchor: doc.indexOf("label") + 1 } })
  assert.ok(lines(view)[1].includes("[**label**](https://example.org/a#b)"))
  assert.equal(view.state.sliceDoc(), doc)
})

test("display options, list guides at each parent depth, and disabling defaults", t => {
  const doc = "top\n- parent\n    - item\n        - child"
  const view = preset(t, doc, { tabSize: 2, lineNumbers: true, spellcheck: true, direction: "rtl", readableLineLength: 65 })
  assert.equal(view.state.tabSize, 2)
  assert.equal(view.contentDOM.dir, "rtl")
  assert.equal(view.contentDOM.getAttribute("spellcheck"), "true")
  assert.ok(view.dom.querySelector(".cm-lineNumbers"))
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-guides").length, 2)
  const last = view.contentDOM.querySelector(".cm-line:last-child")
  assert.equal(last.querySelectorAll(".cm-lp-indent").length, 2)
  view.dispatch({ selection: { anchor: doc.indexOf("item") } })
  assert.equal(last.querySelector(".cm-lp-indent-active").textContent, "    ")
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-indent-active").length, 1)
  view.dispatch({ selection: { anchor: doc.indexOf("parent") } })
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-indent-active").length, 2)
  const bare = preset(t, doc, { indentationGuides: false, shortcuts: false, multipleCursors: false, autoPair: false })
  assert.equal(bare.contentDOM.querySelector(".cm-lp-guides"), null)
  assert.equal(bare.state.facet(EditorState.allowMultipleSelections), false)
  bare.dispatch({ changes: { from: 0, insert: "x" } })
  assert.equal(undo(bare), false)
})

test("comment boundaries survive incremental edits, open comments and code", t => {
  const doc = "\n%%\n# Hidden\n\n`**literal**` and **bold**\n%% after\n\n# Visible"
  const view = preset(t, doc)
  const titles = () => [...view.contentDOM.querySelectorAll(".cm-lp-comment .cm-lp-heading")].map(n => n.textContent)
  assert.deepEqual(titles(), ["Hidden"])
  assert.equal(lines(view)[4], "**literal** and bold")
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-comment .cm-lp-strong").length, 1)
  const close = doc.indexOf("%% after")
  view.dispatch({ changes: { from: close, to: close + 2 } })
  assert.deepEqual(titles(), ["Hidden", "Visible"])
  assert.ok(undo(view))
  assert.deepEqual(titles(), ["Hidden"])
  view.dispatch({ changes: { from: 0, insert: "😀\n" } })
  assert.deepEqual(titles(), ["Hidden"])
  view.dispatch({ effects: setPreviewMode.of("source") })
  assert.deepEqual(lines(view), ("😀\n" + doc).split("\n"))
})

test("raw URLs, emails and link labels keep the correct targets, excluding code and images", t => {
  const doc = "\nhttps://a.org/b. www.a.org <test@a.org> [**shown**](https://b.org) ![alt](https://i.org) `http://code.org`"
  const view = preset(t, doc)
  const urls = () => [...view.contentDOM.querySelectorAll("[data-lp-url]")].map(n => n.dataset.lpUrl)
  assert.deepEqual(urls(), ["https://a.org/b", "https://www.a.org", "mailto:test@a.org", "https://b.org"])
  view.dispatch({ selection: { anchor: doc.indexOf("shown") + 2 } })
  assert.ok(lines(view)[1].includes("[**shown**](https://b.org)"))
  assert.equal(urls().at(-1), "https://b.org")
  assert.equal(view.state.sliceDoc(), doc)
})

test("bare links retain fragments, queries, Unicode and parentheses when clicked", t => {
  const addresses = [
    "https://example.com#заголовок", "https://пример.рф?имя=Даша&n=2",
    "http://localhost:3000/page(1)", "http://[::1]:8000", "www.demo.io?x=y", "имя+tag@example.org",
  ]
  const events = []
  const doc = "x\n\n" + addresses.map(a => "(**" + a + "**).").join(" ") +
    "\n\nssh://server/path file:///test.md javascript:sample data:example"
  const view = preset(t, doc, { onOpenLink: value => events.push(value) })
  const links = [...view.contentDOM.querySelectorAll("[data-lp-url]")]
  assert.deepEqual(links.map(node => node.textContent), addresses)
  for (const link of links) link.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
  assert.deepEqual(events, [...addresses.slice(0,4), "https://" + addresses[4], "mailto:" + addresses[5]])
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-destination:not([data-lp-url])").length, 2)
  view.dispatch({ effects: setPreviewMode.of("source") })
  assert.deepEqual(lines(view), doc.split("\n"))
  assert.equal(view.state.sliceDoc(), doc)
})

test("custom task statuses do not cross out their labels, x does", t => {
  const view = preset(t, "\n- [?] maybe\n- [-] later\n- [x] done\n- [ ] next")
  const labels = () => [...view.contentDOM.querySelectorAll(".cm-lp-complete")].map(n => n.textContent.trim())
  assert.deepEqual(labels(), ["done"])
  view.contentDOM.querySelectorAll("input")[3].click()
  assert.deepEqual(labels(), ["done", "next"])
  assert.ok(undo(view))
  assert.deepEqual(labels(), ["done"])
})

test("temporary Markdown spans stop at real paragraph boundaries without adding syntax to the source", t => {
  for (const [prefix, cls] of [
    ["*", "em"], ["_", "em"], ["**", "strong"], ["~~", "strike"],
    ["==", "highlight"], ["==🟦", "highlight"], ["`", "code"], ["``", "code"],
  ]) {
    const doc = "x\n\n" + prefix + "open\n\nplain"
    const view = preset(t, doc)
    assert.equal(view.contentDOM.querySelector(".cm-lp-" + cls).textContent, "open", prefix)
    assert.equal(lines(view)[2], "open", prefix)
    view.dispatch({ selection: { anchor: doc.indexOf("open") } })
    assert.equal(lines(view)[2], prefix + "open")
    assert.equal(view.state.sliceDoc(), doc)
    view.dispatch({ effects: setPreviewMode.of("source") })
    assert.deepEqual(lines(view), doc.split("\n"))
  }
  const doc = "x\n\n**\n\n==\n\n_a\nnext\n\n`code **literal**\n**bold**\n\nid_part #tag\n\n*a \\* b*"
  const view = preset(t, doc)
  assert.deepEqual(lines(view), "x\n\n**\n\n==\n\na\nnext\n\ncode **literal**\nbold\n\nid_part #tag\n\na * b".split("\n"))
  view.dispatch({ selection: { anchor: doc.indexOf("next") } })
  assert.equal(lines(view)[6], "a")
  assert.equal(view.state.sliceDoc(), doc)
})

test("long inline backticks keep continuation text literal and yield to block syntax", t => {
  const doc = "x\n\nword ```a\n**raw**\n\nb``` then *text*\n\nword ```open\n\n# Title\n\n- item"
  const view = preset(t, doc)
  assert.deepEqual(lines(view), ["x", "", "word a", "**raw**", "", "b then text", "", "word open", "", "Title", "", "- item"])
  view.dispatch({ selection: { anchor: doc.indexOf("then") - 1 } })
  assert.equal(lines(view)[5], "b``` then text")
  view.dispatch({ effects: setPreviewMode.of("source") })
  assert.deepEqual(lines(view), doc.split("\n"))
  assert.equal(view.state.sliceDoc(), doc)
})

test("a reference link resolves its destination without hiding unrelated brackets", t => {
  const doc = "x\n\n[alias][Ref] [brackets] and [unfinished](ur\n\n[ref]: https://example.org"
  const view = preset(t, doc)
  assert.equal(lines(view)[2], "alias [brackets] and unfinished(ur")
  assert.equal(view.contentDOM.querySelector("[data-lp-url]").dataset.lpUrl, "https://example.org")
  view.dispatch({ selection: { anchor: doc.indexOf("alias") } })
  assert.equal(lines(view)[2], "[alias][Ref] [brackets] and unfinished(ur")
  assert.equal(view.state.sliceDoc(), doc)
})

test("reference destinations on a following line update without styling the whole paragraph", t => {
  for (const indent of ["", "  ", "    ", "\t"]) {
    const url = "https://example.test/one"
    const doc = "x\n\n[alias][Ref]\n\n[ref]:\n" + indent + url + "\n\noutside"
    const view = preset(t, doc)
    const target = () => view.contentDOM.querySelectorAll(".cm-line")[2].querySelector("[data-lp-url]")?.dataset.lpUrl
    assert.equal(target(), url)
    assert.equal(view.contentDOM.querySelectorAll(".cm-line")[5].classList.contains("cm-lp-link-definition"),
      indent === "    " || indent === "\t")
    const from = doc.indexOf("one")
    view.dispatch({ changes: { from, to: from + 3, insert: "two" } })
    assert.equal(target(), url.replace("one", "two"))
    view.dispatch({ changes: { from: doc.indexOf("[ref]:") + 6, insert: " **body**" } })
    assert.equal(target(), undefined)
    assert.equal(view.contentDOM.querySelector(".cm-lp-strong").textContent, "body")
    view.dispatch({ effects: setPreviewMode.of("source") })
    assert.deepEqual(lines(view), doc.replace("one", "two").replace("[ref]:", "[ref]: **body**").split("\n"))
  }
})

test("wide list labels keep inline styles, tasks and the original spacing", t => {
  for (const marker of ["-", "23.", "1)"]) {
    const doc = "start\n\n" + marker + "     [x] **done**\n" + " ".repeat(marker.length + 5) + "*extra*"
    const view = preset(t, doc)
    assert.equal(view.contentDOM.querySelector(".cm-lp-task").checked, true)
    assert.equal(view.contentDOM.querySelector(".cm-lp-strong").textContent, "done")
    assert.equal(view.contentDOM.querySelector(".cm-lp-em").textContent, "extra")
    view.dispatch({ effects: setPreviewMode.of("source") })
    assert.deepEqual(lines(view), doc.split("\n"))
    assert.equal(view.state.sliceDoc(), doc)
  }
})

test("reference labels, URLs and their titles reveal independently and round-trip in Source", t => {
  const doc = 'x\n\n[alias][Ref] [id][]\n\n[ref]: https://example.org "Title"\n[id]: <https://example.net>\n[unfinished]: more text'
  const view = preset(t, doc)
  const rendered = lines(view)
  assert.deepEqual(rendered.slice(2), ["alias id", "", 'ref https://example.org "Title"', "id https://example.net", "unfinished more text"])
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-link-icon").length, 0)
  assert.equal(view.contentDOM.querySelector(".cm-lp-link-title").textContent, '"Title"')
  assert.deepEqual([...view.contentDOM.querySelectorAll("[data-lp-url]")].map(el => el.dataset.lpUrl), [
    "https://example.org", "https://example.net", "https://example.org", "https://example.net",
  ])
  const label = doc.indexOf("[ref]:")
  for (const [pos, raw] of [[label, true], [label + 6, true], [label + 7, false], [doc.indexOf("Title"), false]]) {
    view.dispatch({ selection: { anchor: pos } })
    assert.equal(lines(view)[4], raw ? doc.split("\n")[4] : rendered[4])
  }
  view.dispatch({ selection: { anchor: doc.indexOf("example.net") } })
  assert.equal(lines(view)[5], "id <https://example.net>")
  view.dispatch({ selection: { anchor: doc.length, head: 0 } })
  assert.deepEqual(lines(view), doc.split("\n"))
  view.dispatch({ effects: setPreviewMode.of("source"), selection: { anchor: 0 } })
  assert.deepEqual(lines(view), doc.split("\n"))
  assert.equal(view.state.sliceDoc(), doc)
})

test("a comment beginning after formatted text can cross blank lines, with complete pairs and escapes before it", t => {
  const doc = "\n**before** %%short%% and %% start\n\n# Inside\n\nend %% **after**\n\n# Outside"
  const view = preset(t, doc)
  const hidden = () => [...view.contentDOM.querySelectorAll(".cm-lp-comment .cm-lp-heading")].map(el => el.textContent)
  assert.deepEqual(hidden(), ["Inside"])
  assert.equal(lines(view)[1], "before %%short%% and %% start")
  assert.equal(lines(view)[5], "end %% after")
  assert.equal(view.contentDOM.querySelectorAll(".cm-lp-comment .cm-lp-strong").length, 0)
  const end = doc.lastIndexOf("%%")
  view.dispatch({ changes: { from: end, to: end + 2 } })
  assert.deepEqual(hidden(), ["Inside", "Outside"])
  assert.ok(undo(view))
  assert.equal(view.state.sliceDoc(), doc)
  for (const token of ["\\%%", "`%%`", "%%ok%%"]) {
    const clean = "before " + token + "\n\n# Outside"
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: clean } })
    assert.deepEqual(hidden(), [])
    assert.equal(view.state.sliceDoc(), clean)
  }
})
