import { readFile } from "node:fs/promises"
import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"

test("Extended Live Preview in Chrome", async t => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { EditorView } from "@codemirror/view"
      import { foldedRanges, foldable, syntaxTree } from "@codemirror/language"
      import { EditorSelection, EditorState } from "@codemirror/state"
      import { extensions } from "./demo/extensions.js"
      import { setPreviewMode } from "pickaxe-md/core"
      import { previewRanges, previewSelection } from "pickaxe-md"
      window.disclosure = () => {
        const offsets = ranges => ranges.map(r => [r.anchor, r.head])
        return [offsets(view.state.selection.ranges), offsets(previewSelection(view.state).ranges), offsets(previewRanges(view.state))]
      }
      import { createFolding, folding, foldAll, foldLess, foldMore, toggleFold, unfoldAll } from "pickaxe-md/folding"
      import { insertCallout } from "pickaxe-md/callouts"
      import { insertTable } from "pickaxe-md/tables"
      import { undo, redo } from "@codemirror/commands"
      window.mode = value => view.dispatch({effects:setPreviewMode.of(value)})
      window.cellState = () => {
        const editor = EditorView.findFromDOM(document.querySelector(".cm-lp-cell-editor"))
        const { anchor, head } = editor.state.selection.main
        return [editor.state.sliceDoc(), anchor, head]
      }
      window.selectRanges = (...ranges) => view.dispatch({
        selection: EditorSelection.create(ranges.map(([a, b = a]) => EditorSelection.range(a, b)))
      })
      window.folded = () => {
        const ranges = []
        foldedRanges(view.state).between(0, view.state.doc.length, (from,to) => { ranges.push([from,to]) })
        return ranges.sort(([a],[b]) => a - b)
      }
      window.foldable = foldable
      window.parsed = () => syntaxTree(view.state).length
      window.commands = { foldAll, foldLess, foldMore, toggleFold, unfoldAll, insertCallout, insertTable, undo, redo }
      window.mount = (doc, opts) => {
        window.view?.destroy()
        window.events = []
        const host = {
          format: opts.format,
          allowHTML: opts.denyHTML ? raw => !raw.includes("denied") : undefined,
          expandBrackets: opts.expandBrackets,
          previewRequiresModifier: opts.previewRequiresModifier,
          dropText: opts.drop ? (ref, owner) => {
            events.push([ref, owner === view])
            return "[[" + ref.path + "]]"
          } : undefined,
          open: target => events.push(target),
          suggestTags: opts.tags ? query => ["foo","foobar","folder/sub"].filter(t => t.includes(query)) : undefined,
          suggest: query => query.startsWith("My") ? [{target: "My Note#Title", label: "Alias"}]
            : query.startsWith("none") ? []
            : query === "m" ? [{target: "My Note"}, {target: "Nested/More", displayLabel: "More", detail: "Nested/"}]
            : query.includes("^") ? [{target: "Compare#^foo", displayLabel: "Example", detail: "foo"}]
            : query.includes("#") ? [{target: "Compare#Heading **bold**", displayLabel: "Heading **bold**", detail: "H1"}]
            : [{target: "Compare"}],
          preview(target, signal) {
            signal.addEventListener("abort", () => events.push("cancelled"))
            if (opts.slow && target.path === "Slow") return new Promise(resolve => {
              events.push("pending")
              window.resolveSlow = resolve
            })
            if (opts.element) {
              const label = document.createElement("b")
              label.textContent = target.path
              return label
            }
            return "Preview of " + target.path
          },
          image(path, signal) {
            signal.addEventListener("abort", () => events.push("aborted"))
            if (path === "missing.png") return
            if (opts.svg && path.endsWith(".svg")) return opts.svg
            if (opts.slow && path === "pending.png") return new Promise(resolve => { window.completeImage = resolve })
            return Promise.resolve("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==")
          },
        }
        window.view = new EditorView({ parent: document.body, doc,
          extensions: [opts.filterCopy ? EditorView.clipboardOutputFilter.of(text => text.replaceAll("secret", "public")) : [],
          extensions({ appearance: opts.appearance, onOpenLink: url => events.push(url) }, host).map(ext => ext === folding && opts.folding
            ? createFolding(opts.folding) : ext), EditorState.readOnly.of(!!opts.readOnly)] })
        view.focus()
      }
    ` }, bundle: true, write: false,
  })
  const browser = await chromium.launch({ channel: "chrome", headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 720, height: 1500 } })
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  page.on("console", e => { if (e.type() === "error") errors.push(e.text()) })
  page.setDefaultTimeout(2500)
  await page.setContent("<!doctype html><body></body>")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const mount = (doc, opts = {}) => page.evaluate(([doc, opts]) => mount(doc, opts), [doc, opts])
  const read = () => page.evaluate(() => view.state.sliceDoc())
  const selected = () => page.evaluate(() => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to))
  const head = () => page.evaluate(() => view.state.selection.main.head)
  const run = name => page.evaluate(name => commands[name](view), name)
  const cursor = anchor => page.evaluate(anchor => view.dispatch({ selection: { anchor } }), anchor)
  const mode = value => page.evaluate(value => window.mode(value), value)
  const key = page.keyboard
  const get = selector => page.locator(selector)
  const example = await readFile(new URL("./fixtures/Extended.md", import.meta.url), "utf8")
  const modifier = { modifiers: ["ControlOrMeta"] }

  await t.test("full-width link brackets wait for IME commit and avoid rewriting stored text", async () => {
    const session = await page.context().newCDPSession(page)
    const compose = text => session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
    const commit = text => session.send("Input.insertText", { text })
    await mount("【【\n")
    await cursor(3)
    await compose("【【")
    await page.waitForTimeout(45)
    assert.equal(await read(), "【【\n【【")
    await compose("【【中")
    await commit("【【中")
    assert.equal(await read(), "【【\n【【中")
    await mount("")
    for (const [text, expected] of [["！【【", "![["], ["中文", "![[中文"], ["】】", "![[中文]]"]]) {
      await compose(text)
      await commit(text)
      await page.waitForFunction(value => view.state.sliceDoc() === value, expected)
      assert.equal(await head(), expected.length)
    }
    assert.ok(await run("undo"))
    assert.equal(await read(), "")
    await mount("", { expandBrackets: false })
    await key.insertText("【【")
    await page.waitForTimeout(50)
    assert.equal(await read(), "【【")
    await session.detach()
  })

  await t.test("column drags across different heading levels track the correct Markdown columns", async () => {
    const doc = "x\n\n# one here\n## middle level\n### last again\n\ny"
    for (const button of ["left", "middle"]) {
      await mount(doc)
      const point = (level, word, fraction) => get(".cm-lp-h" + level).evaluate((span, [word, fraction]) => {
        const range = document.createRange()
        range.setStart(span.firstChild, 0)
        range.setEnd(span.firstChild, word.length)
        const box = range.getBoundingClientRect()
        return [box.x + box.width * fraction, box.y + box.height / 2]
      }, [word, fraction])
      const a = await point(1, "one", .25), b = await point(3, "last", .87)
      if (button === "left") { await key.down("Shift"); await key.down("Alt") }
      await page.mouse.move(...a)
      await page.mouse.down({ button })
      try {
        assert.equal((await get(".cm-lp-h1").textContent()).startsWith("#"), button === "middle")
        await page.mouse.move(...b, {steps: 5})
      } finally {
        await page.mouse.up({ button })
        if (button === "left") { await key.up("Alt"); await key.up("Shift") }
      }
      await page.waitForFunction(() => document.querySelector(".cm-lp-h3")?.textContent.startsWith("###"))
      const ranges = await page.evaluate(() => view.state.selection.ranges.map(r => [r.anchor, r.head]))
      if (button === "left") {
        assert.deepEqual(ranges, [[0,0],[6,10],[17,21],[33,37]])
      } else {
        assert.equal(ranges.length, 3)
        assert.deepEqual(ranges.map(([a,b]) => [a - ranges[0][0], b - ranges[0][1]]), [[0,0],[11,11],[27,27]])
      }
      await key.press("Escape")
      assert.equal(await page.evaluate(() => view.state.selection.ranges.length), 1)
      assert.equal(await read(), doc)
    }
  })

  await t.test("native primary selection crosses blank lines, a callout, a fence and a live table", async () => {
    await mount(example)
    const from = example.indexOf("\n\n> [!info]"), table = example.indexOf("| Name")
    const to = example.indexOf("\n\n<div>")
    const grid = get(".cm-lp-table")
    for (const [a, b] of [[from, to], [to, from], [table, to], [0, example.length]]) {
      await page.evaluate(([a, b]) => selectRanges([a, b]), [a, b])
      assert.equal(await selected(), example.slice(Math.min(a,b), Math.max(a,b)))
      assert.equal(await grid.locator("table").count(), 1)
      assert.ok(await grid.evaluate(el => el.classList.contains("cm-lp-table-selected") &&
        getComputedStyle(el.querySelector("table"), "::after").backgroundColor !== "rgba(0, 0, 0, 0)"))
      assert.equal(await get(".cm-selectionBackground").count(), 0)
      if (Math.min(a, b) < table) {
        assert.match(await page.evaluate(() => getSelection().toString()), /> \[!info\]\n\n`{3}js\nconst answer = 42\n`{3}/)
        assert.notEqual(await get(".cm-lp-code-start").evaluate(el => getComputedStyle(el, "::selection").backgroundColor), "rgba(0, 0, 0, 0)")
      }
    }
    await page.evaluate(([a,b]) => selectRanges([a,b]), [from, table + 3])
    assert.equal(await grid.count(), 1)
    assert.equal(await get(".cm-lp-table-selected").count(), 0)
    await page.evaluate(() => selectRanges([0,5], [12,16], [25,25]))
    await get(".cm-lp-extra-ranges .cm-selectionBackground").waitFor()
    assert.equal(await get(".cm-cursor-secondary").count(), 2)
    await key.press("Escape")
    await cursor(0)
    await key.press("ControlOrMeta+a")
    assert.equal(await selected(), example)
    assert.equal(await get(".cm-lp-table-selected").count(), 1)
    await mode("source")
    assert.equal(await grid.count(), 0)
    await mode("live")
    assert.equal(await get(".cm-lp-table-selected").count(), 1)
    assert.equal(await read(), example)
  })

  await t.test("Enter, Tab, Shift-Tab, exit and task continuation", async () => {
    await mount("1. First\n2. Second")
    for (const [press, expected, pos] of [
      ["End", "1. First\n2. Second", 8],
      ["Enter", "1. First\n2. \n3. Second", 12],
      ["Tab", "1. First\n\t1. \n2. Second", 13],
      ["Shift+Tab", "1. First\n2. \n3. Second", 12],
      ["Enter", "1. First\n\n2. Second", 9],
    ]) {
      await key.press(press)
      assert.equal(await read(), expected, press)
      assert.equal(await head(), pos, press)
    }
    for (const item of ["- [x] done", "- [?] pending", "- [⚑] later"]) {
      await mount(item)
      await key.press("End")
      await key.press("Enter")
      assert.equal(await read(), item + "\n- [ ] ")
      await key.press("Enter")
      assert.equal(await read(), item + "\n")
    }
  })

  await t.test("smart editing keeps Markdown and the exact caret offset from each keystroke", async () => {
    // ¦ marks the caret in the document before and after the key.
    for (const [before, press, after] of [
      ["[¦](link)", "Enter", "[\n¦\n](link)"],
      ["a (¦) b", "Enter", "a (\n¦\n) b"],
      ["{¦}", "Enter", "{\n¦\n}"],
      ["(¦)", "Shift+Enter", "(\n¦)"],
      ["- [¦]", "Enter", "- [\n- ¦]"],
      ["- a¦ word", "Enter", "- a\n- ¦word"],
      ["- [ ] ¦todo", "Enter", "- [ ] \n- [ ] ¦todo"],
      ["1. [x] done¦", "Enter", "1. [x] done\n2. [ ] ¦"],
      ["> - [!] note¦", "Enter", "> - [!] note\n> - [ ] ¦"],
      ["> > ¦", "Enter", "> \n> ¦"],
      ["- text¦\n    + [x] sub", "Enter", "- text\n    + [ ] ¦\n    + [x] sub"],
      ["- text\n\t- ¦", "Enter", "- text\n- ¦"],
      ["\t¦- ", "Enter", "\n\t¦- "],
      ["- [ ]¦ task", "Enter", "- [ ]\n¦task"],
      ["1. one\n2. two¦\n3. three", "Shift+Enter", "1. one\n2. two\n   ¦\n3. three"],
      ["> - [ ] test¦ more", "Shift+Enter", "> - [ ] test\n>       ¦ more"],
      ["- [ ] ¦", "Backspace", "- [ ]¦"],
      ["1. ¦one", "Backspace", "1.¦one"],
      ["1. a¦\n2. b\n3. c", "Delete", "1. a¦2. b\n2. c"],
      ["¦1. a\n2. b\n3. c", "Delete", "¦. a\n1. b\n2. c"],
      ["    - item¦", "Home", "    - ¦item"],
      ["    - ¦item", "Home", "¦    - item"],
      ["abc¦ def", "Tab", "\tabc¦ def"],
      ["> quoted¦", "Tab", "> \tquoted¦"],
      ["   plain¦", "Shift+Tab", "plain¦"],
      ["- first¦", "Tab", "- first¦"],
      ["- first\n- second¦\n    - child", "Tab", "- first\n\t- second¦\n\t    - child"],
      ["1. a\n\t1. b¦\n2. c", "Shift+Tab", "1. a\n2. b¦\n3. c"],
      ["1. a\n2. b¦\n3. c\n\n# X\n\n9. d", "Tab", "1. a\n\t1. b¦\n2. c\n\n# X\n\n9. d"],
      ["```\n- a¦\n```", "Enter", "```\n- a\n  ¦\n```"],
      ["```\n1. a¦\n9. b\n```", "Enter", "```\n1. a\n   ¦\n9. b\n```"],
      ...(process.platform !== "darwin" ? [] : [
        ["1.¦ one\n2. two\n3. three", "Control+o", "1.¦\n one\n1. two\n2. three"],
        ["1.¦ one\n2. two\n3. three", "Control+t", "1 .¦one\n1. two\n2. three"],
        ["1. one¦\n3. two\n4. three", "Meta+Enter", "1. one\n¦\n2. two\n3. three"],
        ["¦previous\n***\nnext", "Control+n", "previous\n***\n¦next"],
        ["previous\n***\n¦next", "Control+p", "¦previous\n***\nnext"],
        ["¦previous\n> [!note]\n> Body\n\nnext", "Control+n", "previous\n> [!note]\n> Body\n¦\nnext"],
        ["abc\nd¦ef\nghi", "Alt+ArrowUp", "abc\n¦def\nghi"],
        ["abc\ndef¦\nghi", "Alt+ArrowDown", "abc\ndef\nghi¦"],
      ]),
    ]) {
      const doc = before.replace("¦", "")
      await mount(doc)
      await cursor(before.indexOf("¦"))
      await key.press(press)
      const actual = await read(), at = await head()
      assert.equal(actual.slice(0, at) + "¦" + actual.slice(at), after, before + " " + press)
      if (doc !== actual) {
        assert.ok(await run("undo"))
        assert.equal(await read(), doc, "undo " + press)
      }
    }
  })

  await t.test("soft list breaks keep the caret aligned before the first letter is typed", async () => {
    for (const source of [false, true]) {
      for (const [prefix, gap] of [["- a", 2],["1. a",3],["- [ ] a",6],["- a\n  - b",4]]) {
        await mount(prefix)
        if (source) await mode("source")
        await cursor(prefix.length)
        await key.press("Shift+Enter")
        assert.equal(await read(), prefix + "\n" + " ".repeat(gap))
        const caret = () => page.evaluate(() => {
          const pos = view.state.selection.main.head
          const row = view.contentDOM.lastElementChild
          return [view.coordsAtPos(pos).left, row.offsetHeight]
        })
        const before = await caret()
        assert.ok(before[1] > 24)
        await key.press("x")
        await key.press("ArrowLeft")
        // A complete four-space guide expands only once text follows it.
        const typed = await caret()
        assert.equal(typed[1], before[1])
        assert.equal(Math.round(typed[0] - before[0]), gap === 4 ? 19 : 0)
        await key.press("Delete")
        assert.deepEqual(await caret(), before)
      }
    }
  })

  await t.test("list edits distinguish carets, selected items and continuation lines", async () => {
    // Each result includes both endpoints for every cursor. Null means
    // the keystroke changed just the selection.
    for (const [doc, ranges, command, expected, offsets] of [
      ["- parent\n  continuation\n  next\n- end", [[31]], "Tab", "- parent\n  continuation\n  next\n\t- end", [[32,32]]],
      ["- A\n- B\n\t- C\n- D", [[6,7]], "Tab", "- A\n\t- B\n\t- C\n- D", [[7,8]]],
      ["- A\n- B\n\t- C\n- D", [[7]], "Tab", "- A\n\t- B\n\t\t- C\n- D", [[8,8]]],
      ["- A\n\t- B\n\t\t- C\n- D", [[1,8]], "Shift+Tab", "- A\n- B\n\t- C\n- D", [[1,7]]],
      ["1. a\n2. b\n3. c", [[6,14]], "Tab", "1. a\n\t1. b\n\t2. c", [[9,16]]],
      ["1. a\n2. b\n3. c", [[14,6]], "Tab", "1. a\n\t1. b\n\t2. c", [[16,9]]],
      ["1. a\n2. b\n3. c", [[6]], "Tab", "1. a\n\t1. b\n2. c", [[6,6]]],
      ["1. a\n    2. b\n    9. c\n2. end", [[4]], "Enter", "1. a\n    2. \n    3. b\n    4. c\n2. end", [[12,12]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[6,13]], "Enter", "- one\n\n\t\t\t- three\n- four", [[8,8]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[6],[29]], "Enter", "- one\n\n\t- two\n\t\t- three\n- four\n", [[8,8],[31,31]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[6],[29]], "Shift+Enter", "- one\n\n\t- two\n\t\t- three\n- four\n", [[7,7],[31,31]]],
      ["- a\n  > quote\n- b\n- c", [[20]], "Tab", "- a\n  > quote\n- b\n\t- c", [[21,21]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[6]], "Shift+ArrowUp", null, [[6,0]]],
      ["- list\n  first\n   - second\n  third\n- last", [[9]], "ArrowUp", null, [[2,2]]],
      ["- parent\n\tcontinuation\n\ttext\n- end", [[10]], "ArrowUp", null, [[0,0]]],
      ["1. [ ] one\n\t- [ ] two\n\t- [x] three\n2. [ ] four", [[0]], "Shift+ArrowDown", null, [[0,11]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[0]], "Meta+d", "\t- two\n\t\t- three\n- four", [[0,0]]],
      ["- one\n  - two\n    - three\n- four", [[0],[6],[14],[26]], "Tab", "- one\n\t  - two\n\t    - three\n\t- four", [[0,0],[7,7],[15,15],[29,29]]],
    ]) {
      await mount(doc)
      await page.evaluate(ranges => selectRanges(...ranges), ranges)
      await key.press(command.replace("Meta+", "ControlOrMeta+"))
      assert.equal(await read(), expected ?? doc, command + " in " + doc)
      assert.deepEqual(await page.evaluate(() => view.state.selection.ranges.map(r => [r.anchor, r.head])),
        offsets, command + " in " + doc)
      if (expected !== null) {
        assert.ok(await run("undo"))
        assert.equal(await read(), doc)
      }
    }
  })

  await t.test("deleting above previews skips rendered blocks and keeps a newly recognized grid unfocused", async () => {
    for (const [doc, ranges, offsets] of [
      ["1. a\n2. b\n---\n1. c\n2. d", [[9]], [13]],
      ["previous\n***\nnext line", [[8]], [13]],
      ["previous\n***\nnext line", [[9,1]], [1]],
      ["previous\n> [!info]\nnext line", [[8]], [19]],
      ["previous\n > [!tip]- title\n> hidden\nnext line", [[0],[9]], [0]],
      ["previous\n|a|b|\n|---|---|\n|1|2|\nnext line", [[8]], [5]],
    ]) {
      await mount(doc)
      await page.evaluate(ranges => selectRanges(...ranges), ranges)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await key.press("ControlOrMeta+d")
      const actual = await page.evaluate(() => [view.hasFocus, view.state.selection.ranges.map(r => r.head)])
      assert.deepEqual(actual, [true, offsets], doc)
      assert.ok(await run("undo"))
      assert.equal(await read(), doc)
    }
    await mount("previous\n```js\nlet x = 1\n```\nnext line")
    await cursor(8)
    await key.press("Shift+ArrowDown")
    assert.equal(await selected(), "\n```js")
    await mount("above line\n\n<p>Text</p>\n\nbelow line")
    await cursor(26)
    await key.press("Shift+ArrowUp")
    assert.equal(await head(), 24)
  })

  await t.test("callout selection includes indentation and requires a top-level opener", async () => {
    const raw = "  > [!info]\n  > hi"
    const doc = "above\n\n" + raw + "\n\nbelow"
    await mount(doc)
    await cursor(7)
    assert.equal(await get(".cm-lp-callout-box").count(), 0)
    await cursor(6)
    await get(".cm-lp-callout-edit").click()
    assert.equal(await selected(), raw)
    assert.equal(await head(), 7)
    assert.equal(await read(), doc)
    await mount("x\n\n- > [!note]\n  > plain\n\n> > [!tip]\n> > plain")
    assert.equal(await get(".cm-lp-callout-box").count(), 0)
  })

  await t.test("vertical selection follows labels and crosses whole rendered blocks one source line at a time", async () => {
    for (const [text, direction, heads] of [
      ["- foo\n    - b\n    - c\n- d", "Down", [2, 5, 15, 23, 27]],
      ["1. one\n2. two", "Down", [2, 6, 13]],
      ["- [ ] foo\n- [x] **done**", "Down", [2, 9, 13]],
      ["> [!info]- Title\n> body", "Up", [27, 20, 3, 2, 0]],
      ["---", "Up", [7, 3, 2, 0]],
      ["# A **bold** and _em_", "Up", [25, 3, 2, 0]],
      ["`inline code` and `` `literal` ``", "Up", [37, 3, 2, 0]],
    ]) {
      const doc = "x\n\n" + text + "\n\ny"
      const anchor = direction === "Up" ? doc.length : 0
      await mount(doc)
      await cursor(anchor)
      for (const expected of heads) {
        await key.press("Shift+Arrow" + direction)
        assert.deepEqual(await page.evaluate(() => {
          const { anchor, head } = view.state.selection.main
          return [anchor, head]
        }), [anchor, expected], text)
      }
      assert.equal(await read(), doc)
    }
  })

  await t.test("headings use line metrics at column zero and label metrics only inside a bullet", async () => {
    const doc = "above\n\n# abc\td\n\n # Indented\n\n- # Label\n-  # Literal\n\n1. # Number\n\n> # Quote"
    for (const source of [false, true]) {
      await mount(doc)
      if (source) await mode("source")
      const rows = await page.evaluate(() => Array.from(view.contentDOM.children, row => {
        const c = getComputedStyle(row)
        const label = row.querySelector(".cm-lp-heading")
        return [row.innerText, Math.round(parseFloat(c.fontSize)), Math.round(parseFloat(c.paddingTop)),
          label ? Math.round(parseFloat(getComputedStyle(label).fontSize)) : 0]
      }))
      assert.deepEqual(rows[2], [source ? "# abc\td" : "abc\td", 26, source ? 0 : 16, 26])
      assert.deepEqual(rows[4], [source ? " # Indented" : " Indented", 16, 0, 0])
      assert.deepEqual(rows[6], [source ? "- # Label" : "- Label", 16, 1, 26])
      assert.deepEqual(rows[7], ["-  # Literal", 16, 1, 0])
      assert.deepEqual(rows[9], ["1. # Number", 16, 1, 0])
      assert.deepEqual(rows[11], ["> # Quote", 16, 0, 0])
      await cursor(doc.indexOf("abc"))
      const x = await page.evaluate(() => {
        const row = view.state.doc.line(3)
        return view.coordsAtPos(row.to - 1).left - view.coordsAtPos(row.from).left
      })
      assert.ok(Math.abs(x - 78) < 1, String(x))
      assert.equal(await read(), doc)
    }
  })

  await t.test("quote rails follow the current prefix through lazy lines, block starts and lists", async () => {
    const doc = "intro\n\n> > Inner\n> Outer\nlazy\n  # Title\n  paragraph\n\n- item\n  > q\n  next\n\n- > literal\n  after"
    await mount(doc)
    const rails = () => page.evaluate(() => Array.from(view.contentDOM.children, row =>
      row.classList.contains("cm-lp-quote-row") ? getComputedStyle(row, "::after").width : ""))
    const expected = ["", "", "28px", "14px", "14px", "14px", "", "", "", "14px", "14px", "", "", ""]
    assert.deepEqual(await rails(), expected)
    assert.equal(await get(".cm-line").nth(12).locator(".cm-lp-quote-hidden").count(), 0)
    assert.equal(await get(".cm-line").nth(13).evaluate(row => getComputedStyle(row).textIndent), "-24px")
    await cursor(doc.indexOf("Outer"))
    assert.deepEqual(await rails(), expected)
    await key.press("Backspace")
    await run("undo")
    assert.equal(await read(), doc)
    assert.deepEqual(await rails(), expected)
  })

  await t.test("callout headings apply rendered closing rules independently of quoted source", async () => {
    const doc = "outside\n\n> [!info]\n> # One#\n> ## Two ##  \n> Title\n> ===\n\nend"
    await mount(doc)
    const labels = () => get(".cm-lp-callout-box .cm-lp-heading").allTextContents()
    assert.deepEqual(await labels(), ["One#", "Two", "Title"])
    await cursor(doc.indexOf("Two"))
    assert.equal(await get(".cm-lp-heading").count(), 0)
    assert.equal(await get(".cm-line").nth(4).textContent(), "> ## Two ##  ")
    await cursor(0)
    assert.deepEqual(await labels(), ["One#", "Two", "Title"])
    assert.equal(await read(), doc)
  })

  await t.test("dividers reveal only at their marker and a click selects the entire source line", async () => {
    for (const raw of ["---", "  - - -", "> ---", "> * * *"]) {
      const prefix = "before\n\n"
      const doc = prefix + raw + "\n\nafter"
      await mount(doc)
      const rule = get(".cm-lp-rule")
      const left = (await get(".cm-line").first().boundingBox()).x
      const box = await rule.boundingBox()
      assert.equal(box.x - left, 6)
      assert.equal(box.height, 2)
      const firstMark = prefix.length + raw.search(/[-*]/)
      await cursor(firstMark)
      assert.equal(await rule.count(), 0)
      if (firstMark > prefix.length) {
        await cursor(firstMark - 1)
        assert.equal(await rule.count(), 1)
      }
      await cursor(0)
      await page.evaluate(() => view.dispatch({changes: { from: 0, insert: "xx" }}))
      await rule.click()
      assert.equal(await selected(), raw)
      assert.equal(await head(), prefix.length + 2)
      await key.type("z")
      assert.equal(await read(), "xx" + prefix + "z\n\nafter")
      await run("undo")
      assert.equal(await read(), "xx" + doc)
      await mode("source")
      assert.equal(await rule.count(), 0)
    }
    await mount("above\n\n> [!note]\n> Title\n> ---\n\nend")
    assert.equal(await get("hr").count(), 0)
    assert.equal(await get(".cm-lp-h2").textContent(), "Title")
    await cursor(11)
    // An active callout reveals the marker across the entire block.
    assert.equal(await get(".cm-lp-rule").count(), 0)
    assert.equal(await get(".cm-lp-rule-source").innerText(), "> ---")
    await cursor(0)
    assert.equal(await get("hr").count(), 0)
  })

  await t.test("typing Setext promotes only the preceding line and leaves earlier prose intact", async () => {
    const doc = "prior text\nTitle\n"
    for (const source of [false, true]) {
      await mount(doc)
      if (source) await mode("source")
      await cursor(doc.length)
      for (const [press, suffix, level, sameSize] of [
        ["-", "-", 0], ["-", "--", 2, true], ["-", "---", 2, false],
        ["Backspace", "--", 2, true], ["Backspace", "-", 0], ["Backspace", "", 0],
        ["=", "=", 1, true], ["=", "==", 1, true], ["=", "===", 1, false],
      ]) {
        await key.press(press)
        assert.equal(await read(), doc + suffix)
        assert.equal(await head(), doc.length + suffix.length)
        const rows = await page.evaluate(() => [...view.contentDOM.children].map(row => {
          const label = row.querySelector(".cm-lp-heading")
          return [label?.classList.contains("cm-lp-h1") ? 1 : label ? 2 : 0, row.offsetHeight]
        }))
        assert.deepEqual(rows.map(([h]) => h), [0, level, sameSize ? level : 0], suffix)
        if (level) assert.equal(rows[1][1] === rows[2][1], sameSize, suffix)
      }
    }
    await mount("prior text\nTitle\n  ===")
    assert.equal(await get(".cm-lp-h2").textContent(), "Title")
    await mount("- one\n  ---\n- ***\n- [ ] task\n  ___")
    assert.equal(await get(".cm-lp-rule").count(), 0)
  })

  await t.test("a Setext title next to a table stays editable through the second dash and Backspace", async () => {
    const doc = "before\n\n| A | B |\n|---|---|\n| x | y |\n"
    await mount(doc)
    await cursor(doc.length)
    for (const [press, rows] of [["-",2],["-",1],["-",1],["Backspace",1],["Backspace",2]]) {
      await key.press(press)
      assert.equal(await get("tr").count(), rows)
      assert.equal(await head(), (await read()).length)
      assert.equal(await get(".cm-lp-h2").first().count(), rows === 1 ? 1 : 0)
      if (rows === 1) assert.equal(await get(".cm-lp-h2").first().textContent(), "| x | y |")
    }
    await key.press("Backspace")
    assert.equal(await read(), doc)
    await mount("before\n\n| A | B |\n|---|---|\n---")
    assert.equal(await get("table").count(), 0)
    assert.equal(await get(".cm-lp-h2").first().textContent(), "|---|---|")
    assert.ok((await get(".cm-content").textContent()).includes("| A | B |"))
  })

  await t.test("fold commands use the whole note before background parsing catches up", async () => {
    const doc = "# Intro\n" + "long paragraph\n\n".repeat(350) + "~~~\n# literal\n~~~\n\n" +
      "Second\n======\n\ntext\n\n## Sub\n\n- outer\n  - inner\n\n# Last\nend"
    const second = doc.indexOf("Second"), sub = doc.indexOf("## Sub"), last = doc.indexOf("# Last")
    const first = [7,second - 1]
    const all = [first,[second + 6,last - 1],[sub + 6,last - 1],
      [doc.indexOf("- outer") + 7,doc.indexOf("- inner") + 7],[last + 6,doc.length]]
    // Mount and invoke the command in one task, before the idle parser runs.
    for (const [command, pos, expected] of [
      ["toggleFold",0,[first]], ["toggleFold",sub,[all[2]]],
      ["foldMore",doc.indexOf("text"),[all[1]]], ["foldAll",0,all],
    ]) {
      const [initial, ranges, same] = await page.evaluate(([doc, command, pos]) => {
        mount(doc,{})
        const initial = parsed()
        selectRanges([pos])
        commands[command](view)
        return [initial,folded(),view.state.sliceDoc() === doc]
      }, [doc, command, pos])
      assert.ok(initial < second)
      assert.deepEqual(ranges, expected, command)
      assert.ok(same)
      await run("unfoldAll")
      assert.equal(await read(), doc)
    }
    const service = await page.evaluate(doc => {
      mount(doc,{})
      const {from,to} = foldable(view.state, 0, view.state.doc.line(1).to)
      return [from,to]
    }, doc)
    assert.deepEqual(service, first)
    await get(".cm-lp-fold").first().click()
    assert.deepEqual(await page.evaluate(() => folded()), [first])
    assert.equal(await read(), doc)
  })

  await t.test("visible fold arrows follow scrolling, adjacent headings and indentation across blank rows", async () => {
    const lines = ["# Empty","# Parent","text","","  child","","# Next","## Nested","body","",
      "- item","    - subitem","","Title","=====","last line",""]
    const doc = (lines.join("\n") + "\n").repeat(44)
    const result = await page.evaluate(async ([doc, count]) => {
      mount(doc,{})
      view.dom.style.height = "420px"
      const errors = []
      const expected = new Set([1,2,6,7,10,13])
      let checked = 0
      for (const style of ["live", "source"]) {
        mode(style)
        for (const i of [1,79,147,233,324,432,619,725,372,5]) {
          view.dispatch({selection:{anchor:view.state.doc.line(i).from},scrollIntoView:true})
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          for (const line of view.contentDOM.querySelectorAll(":scope > .cm-line")) {
            const row = view.state.doc.lineAt(view.posAtDOM(line))
            if (row.from >= parsed()) continue
            const button = line.querySelector(".cm-lp-fold")
            if (!!button !== expected.has((row.number-1) % count)) errors.push([style,row.number,row.text])
            checked++
          }
        }
      }
      return {errors,checked}
    }, [doc,lines.length])
    assert.deepEqual(result.errors, [])
    assert.ok(result.checked > 250)
    assert.equal(await read(), doc)
  })

  await t.test("folding nested lists and headings, including switching to Source", async () => {
    const doc = "# A\n\n- top\n    - child\n\n## B\n\ntext\n\n# C\n\nend"
    await mount(doc)
    await cursor(doc.indexOf("top"))
    assert.ok(await run("toggleFold"))
    assert.doesNotMatch(await get(".cm-content").innerText(), /child/)
    assert.ok(await run("unfoldAll"))
    assert.match(await get(".cm-content").innerText(), /child/)
    assert.ok(await run("foldAll"))
    assert.doesNotMatch(await get(".cm-content").innerText(), /text|child|end/)
    await mode("source")
    assert.doesNotMatch(await get(".cm-content").innerText(), /text|child|end/)
    assert.ok(await run("unfoldAll"))
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await read(), doc)
  })

  await t.test("Source keeps syntax, all characters and the original selection across modes", async () => {
    const doc = "# Title\n\n**bold** and _italics_ and ~~strike~~ and ==🟢green==\n`code` #tag #test/foo [site](https://example.org) [[Name|Link]]\n%%comment%%\n\n> quote\n\n---\n\n- item\n    - nested\n- [x] task\n\n```js\nconst a=1\n```\n\n![alt](img.png)\n\n| x | y |\n|---|---|\n| 1 | 2 |"
    await mount(doc)
    await page.evaluate(([a,b]) => selectRanges([a,b]), [doc.indexOf("%%"), doc.indexOf("bold")])
    await mode("source")
    assert.equal(await head(), doc.indexOf("bold"))
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await get(".cm-lp-h1").textContent(), "# Title")
    assert.equal(await get(".cm-lp-strong").textContent(), "**bold**")
    assert.equal(await get(".cm-lp-raw-url").first().textContent(), "https://example.org")
    assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["`", "code", "`"])
    assert.equal(await get(".cm-lp-code-line").count(), 3)
    assert.equal(await get(".cm-lp-table-source").count(), 3)
    assert.equal(await get(".cm-lp-table, .cm-lp-image, .cm-lp-task, .cm-lp-bullet, .cm-lp-rule").count(), 0)
    const observed = await get(".cm-line").evaluateAll(rows => rows.map(row =>
      row.getBoundingClientRect().top - rows[0].getBoundingClientRect().top))
    const reference = [0,31,55,79,103,127,151,175,199,223,247,273,300,326,350,371,392,413,437,461,485,506,527]
    for (const [i, offset] of reference.entries()) assert.ok(Math.abs(observed[i] - offset) <= 3, "Source line " + i)
    await mode("live")
    assert.equal(await head(), doc.indexOf("bold"))
    assert.equal(await read(), doc)
    await mode("source")
    await cursor(doc.indexOf("- item") - 1)
    await key.press("ArrowDown")
    assert.equal(await head(), doc.indexOf("- item"))
    assert.equal(await run("undo"), false)
  })

  await t.test("Obsidian section boundaries, nested folds and caret steps", async () => {
    const doc = await readFile(new URL("./fixtures/Folding.md", import.meta.url), "utf8")
    await mount(doc)
    const row = text => get(".cm-line").filter({ hasText: text }).first()
    const arrow = text => row(text).locator(".cm-lp-fold")
    assert.equal(await get(".cm-gutters").count(), 0)
    assert.equal(await get(".cm-lp-fold").count(), 8)
    assert.equal(await arrow("Empty").count(), 0)
    assert.equal(await arrow("End").count(), 1)
    await arrow("End").click()
    assert.equal(await row("End").innerText(), "End…")
    await arrow("End").click()
    const firstLine = (await row("Start here").boundingBox()).y + 12
    for (const [label, expected] of [["Parent",68],["Child",161],["Sibling",383],["Subheading",434],["Next",527]]) {
      const rect = await row(label).locator(".cm-lp-heading").boundingBox()
      const delta = rect.y + rect.height / 2 - firstLine
      assert.ok(Math.abs(delta - expected) < 5, label + " offset " + delta)
    }
    assert.equal(await arrow("Child").evaluate(el => getComputedStyle(el).opacity), "0")
    await row("Child").hover()
    assert.equal(await arrow("Child").evaluate(el => getComputedStyle(el).opacity), "1")
    const first = await arrow("one").boundingBox()
    const second = await arrow("two").boundingBox()
    assert.ok(second.x - first.x > 32)
    await arrow("two").click()
    await arrow("one").click()
    await arrow("one").click()
    assert.equal(await arrow("two").getAttribute("aria-expanded"), "false")
    assert.equal(await head(), 0)
    await cursor(doc.indexOf("Child body") + 3)
    await arrow("Child").click()
    const end = doc.indexOf("## Sibling") - 1
    assert.equal(await head(), doc.indexOf("Child body") + 3)
    assert.equal(await page.evaluate(() => {
      const selection = getSelection()
      return view.posAtDOM(selection.anchorNode, selection.anchorOffset)
    }), end)
    assert.equal(await row("Child").innerText(), "Child…")
    assert.equal(await row("Child body").count(), 0)
    assert.ok((await row("Sibling").boundingBox()).y - (await row("Child").boundingBox()).y < 48)
    await key.press("ArrowLeft")
    assert.equal(await head(), doc.indexOf("Child body") - 1)
    assert.equal(await row("Child").innerText(), "## Child…")
    await key.press("ArrowRight")
    assert.equal(await head(), end)
    await key.press("ArrowRight")
    assert.equal(await head(), end + 1)
    await arrow("Parent").click()
    assert.equal(await row("Sibling").count(), 0)
    await row("Parent").locator(".cm-lp-ellipsis").click()
    assert.equal(await arrow("Child").getAttribute("aria-expanded"), "false")
    await row("Child").locator(".cm-lp-ellipsis").click()
    assert.equal(await arrow("two").getAttribute("aria-expanded"), "false")
    await mode("source")
    assert.equal(await arrow("two").getAttribute("aria-expanded"), "false")
    assert.ok(await get(".cm-lp-ellipsis").count() > 0)
    await arrow("Parent").click()
    await mode("live")
    assert.equal(await arrow("Parent").getAttribute("aria-expanded"), "false")
    await mode("source")
    assert.ok(await run("unfoldAll"))
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await read(), doc)
  })

  await t.test("clicking a fold arrow preserves host focus and does not send typing into a hidden cell", async () => {
    const doc = "start\n\n# Outer\n\nintro\n\n## Inner\n\n| A long | Front |\n| ------ | ----- |\n| Bread  | Honey |\n\n# Last\n\noutro"
    const arrow = get(".cm-lp-fold").first()
    await mount(doc)
    await page.evaluate(() => {
      const field = document.createElement("input")
      field.id = "host-field"
      document.body.append(field)
      field.focus()
    })
    await arrow.click()
    await key.type("host")
    assert.equal(await get("#host-field").inputValue(), "host")
    assert.equal(await read(), doc)
    await arrow.click()
    await get("#host-field").evaluate(input => input.remove())
    await get("td").nth(1).click()
    await key.press("ControlOrMeta+a")
    assert.deepEqual(await page.evaluate(() => cellState()), ["Honey",0,5])
    await arrow.click()
    assert.equal(await get("table").count(), 0)
    await key.type("x")
    assert.equal(await read(), doc)
    assert.equal(await selected(), "Honey")
    await get(".cm-lp-ellipsis").click()
    await get(".cm-lp-cell-editor").waitFor()
    assert.deepEqual(await page.evaluate(() => cellState()), ["Honey",0,5])
    assert.equal(await read(), doc)
  })

  await t.test("Fold all collapses every level and a direct round trip restores the caret", async () => {
    const doc = await readFile(new URL("./fixtures/Folding.md", import.meta.url), "utf8")
    await mount(doc)
    const arrow = label => get(".cm-line").filter({ hasText: label }).first().locator(".cm-lp-fold")
    const pos = doc.indexOf("Child body") + 4
    await cursor(pos)
    await arrow("Child").click()
    await arrow("Child").click()
    assert.equal(await head(), pos)
    await cursor(0)
    await run("foldAll")
    assert.equal(await get(".cm-lp-ellipsis").count(), 3)
    for (const label of ["Parent", "Child", "one", "two"]) {
      assert.equal(await arrow(label).getAttribute("aria-expanded"), "false", label)
      await arrow(label).click()
    }
    await run("unfoldAll")
    assert.equal(await get(".cm-lp-ellipsis").count(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("indentation folds follow columns and skip blank lines, independent of list syntax", async () => {
    const doc = "title\n\n  one\n   child\n  two\n\nend\n- item\nlazy\n\n[^a]: first\n    continuation\n\n# Heading\nbody"
    await mount(doc)
    const buttons = get(".cm-lp-fold")
    assert.equal(await buttons.count(), 4)
    assert.equal(await buttons.first().getAttribute("aria-label"), "Collapse section")
    await buttons.first().click()
    assert.deepEqual((await get(".cm-line").allTextContents()).slice(0, 3), ["title…", "", "end"])
    await mode("source")
    await get(".cm-lp-ellipsis").click()
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    await mount(doc, { folding: { indentation: false } })
    assert.deepEqual(await buttons.evaluateAll(els => els.map(el => el.ariaLabel)), ["Collapse heading"])
    await mount(doc, { folding: { headings: false } })
    assert.equal(await buttons.count(), 3)
    await mount("1. item\n  1. nested\n  2. next\n2. last")
    assert.equal(await buttons.count(), 1)
    await buttons.click()
    assert.equal(await get(".cm-line").count(), 2)
  })

  await t.test("folding preserves reversed selections and moves through nested levels", async () => {
    const doc = "Before\n\n# Top\n\nFirst\n\n## Sub\n\nBody\n\n# Next\n\nLast"
    const pos = () => page.evaluate(() => {
      const { anchor, head } = view.state.selection.main
      return [anchor, head]
    })
    await mount(doc)
    const first = get(".cm-lp-fold").first()
    await page.evaluate(() => selectRanges([20, 14]))
    await first.click()
    assert.deepEqual(await pos(), [20, 14])
    await first.click()
    assert.deepEqual(await pos(), [20, 14])
    await first.click()
    await key.press("Shift+ArrowRight")
    assert.deepEqual(await pos(), [20, 35])
    await key.press("Shift+ArrowLeft")
    assert.deepEqual(await pos(), [20, 13])
    await run("unfoldAll")
    await cursor(doc.indexOf("Body"))
    assert.equal(await run("toggleFold"), false)
    for (const [command, label] of [["foldMore", "Sub…"], ["foldMore", "Top…"], ["foldLess", "Sub…"]]) {
      assert.ok(await run(command))
      assert.equal(await get(".cm-lp-folded").innerText(), label)
    }
    assert.ok(await run("foldLess"))
    assert.equal(await get(".cm-lp-folded").count(), 0)
    assert.equal(await head(), doc.indexOf("Body"))
    assert.equal(await read(), doc)
    await mount(doc, { folding: { revealBeforeDelete: false } })
    await cursor(doc.indexOf("First") - 2)
    await first.click()
    await key.press("Delete")
    assert.equal(await read(), "Before\n\n# Top\n# Next\n\nLast")
    assert.ok(await run("undo"))
    assert.equal(await read(), doc)
  })

  await t.test("editing a folded title and undo keep that section closed and reveal hidden ancestors", async () => {
    const doc = "Before\n\n# Top\n\nFirst\n\n## Sub\n\nBody\n\n# Next\n\nLast"
    const offsets = () => page.evaluate(() => folded().map(([from]) => from))
    for (const [pos, press, width] of [[10,"ControlOrMeta+b",4],[13,"x",1],[13,"Enter",1],[28,"Enter",1]]) {
      await mount(doc)
      await cursor(pos)
      await run("foldAll")
      const original = await offsets()
      assert.deepEqual(original,[13,28,42])
      await key.press(press)
      // Editing the nested heading reveals its parent, even after undo.
      const retained = pos === 28 ? [28,42] : original
      const next = retained.map(from => from >= pos ? from + width : from)
      assert.deepEqual(await offsets(),next)
      assert.ok(await run("undo"))
      assert.deepEqual(await offsets(),retained)
      assert.equal(await read(),doc)
      assert.ok(await run("redo"))
      assert.deepEqual(await offsets(),next)
    }
    await mount(doc)
    await cursor(16)
    await run("foldAll")
    await key.press("Shift+Tab")
    assert.deepEqual(await offsets(),[28,42])
    assert.equal(await read(),doc)
    await page.evaluate(() => selectRanges([10,36]))
    await run("foldAll")
    await key.press("ControlOrMeta+/")
    assert.deepEqual(await offsets(),[46])
    assert.equal(await read(),doc.slice(0,10) + "%%" + doc.slice(10,36) + "%%" + doc.slice(36))
    assert.ok(await run("undo"))
    assert.equal(await read(),doc)
    assert.deepEqual(await offsets(),[42])
  })

  await t.test("alternate delete shortcuts reveal hidden text and keep adjacent titles intact", async () => {
    const doc = "Start\n\n# Top\nbody\n\n# Next\nend"
    const start = doc.indexOf("\nbody"), end = doc.indexOf("\n# Next")
    const close = async (position, revealBeforeDelete = true) => {
      await mount(doc, { folding: { revealBeforeDelete } })
      await page.evaluate(range => selectRanges(range), position)
      await get(".cm-lp-fold").first().click()
      assert.deepEqual(await page.evaluate(() => folded()), [[start,end]])
    }
    const mac = process.platform === "darwin"
    for (const press of ["Shift+Backspace","Shift+Delete", ...mac ? [
      "Control+h","Control+Alt+h","Control+d","Control+k","Control+Backspace",
      "Alt+Shift+Backspace","Meta+Shift+Backspace",
    ] : []]) {
      await close([start + 2])
      await key.press(press)
      assert.equal(await read(), doc, press)
      assert.deepEqual(await page.evaluate(() => folded()), [], press)
    }
    await close([end,start])
    await key.press("Backspace")
    assert.equal(await read(), doc.slice(0,start) + doc.slice(end))
    assert.ok(await run("undo"))
    assert.equal(await read(), doc)
    if (!mac) return
    for (const position of [[start + 2],[end],[start,start + 2],[end - 1,start + 1]]) {
      await close(position, false)
      await key.press("Control+Backspace")
      assert.equal(await read(), doc.slice(0,start) + doc.slice(end))
      assert.equal(await head(), start)
      assert.ok(await run("undo"))
      assert.equal(await read(), doc)
    }
    await close([end], false)
    await key.press("Shift+Delete")
    assert.equal(await read(), doc)
    assert.equal(await head(), end)
    for (const position of [[end,end + 2],[end + 2,end]]) {
      await close(position, false)
      await key.press("Control+Backspace")
      assert.equal(await read(), doc.replace("# Next"," Next"))
      assert.equal(await head(), end + 1)
      assert.ok(await run("undo"))
      assert.equal(await read(), doc)
    }
  })

  await t.test("edits around a fold never silently delete hidden text", async () => {
    const doc = "Start\n\n# Parent\nbody\n\n## Child\ntext\n\n# Next\nend"
    const arrow = get(".cm-lp-fold").first()
    await mount(doc)
    await cursor(doc.indexOf("body"))
    await arrow.click()
    await key.press("Backspace")
    assert.equal(await read(), doc)
    assert.equal(await arrow.getAttribute("aria-expanded"), "true")
    await cursor(doc.indexOf("body") - 1)
    await arrow.click()
    await key.type("!")
    assert.equal(await read(), doc.replace("Parent", "Parent!"))
    assert.equal(await arrow.getAttribute("aria-expanded"), "false")
    await key.press("Delete")
    assert.equal(await arrow.getAttribute("aria-expanded"), "true")
    await run("undo")
    assert.equal(await read(), doc)
    await cursor(doc.indexOf("body") + 1)
    await arrow.click()
    await key.press("Enter")
    assert.equal(await read(), doc.replace("body", "b\nody"))
    assert.equal(await arrow.getAttribute("aria-expanded"), "true")
    await run("undo")
    assert.equal(await read(), doc)
    await cursor(doc.indexOf("# Parent"))
    await arrow.click()
    await key.press("Delete")
    // Editing a prefix can leave a mapped fold on an ordinary text line.
    await get(".cm-lp-ellipsis").click()
    assert.equal(await get(".cm-lp-ellipsis").count(), 0)
    assert.match(await get(".cm-content").innerText(), /body/)
  })

  await t.test("nested callout boxes keep their outer background, padding and hit area", async () => {
    await mount(example)
    const outer = get(".cm-lp-callout-box").first()
    const nested = outer.locator(".cm-lp-callout-box")
    const measure = async (outerHeight, innerHeight) => {
      const a = await outer.boundingBox(), b = await nested.boundingBox()
      assert.deepEqual([a.height, b.height, b.x - a.x, b.y - a.y, a.width - b.width, a.y + a.height - b.y - b.height].map(Math.round),
        [outerHeight, innerHeight, 24, 89, 36, 28])
    }
    await measure(162, 45)
    const origin = await outer.boundingBox()
    for (const [selector, offset] of [[".cm-lp-code-start",255], [".cm-lp-table table",358], [".cm-lp-html",488]]) {
      const block = await get(selector).boundingBox()
      assert.equal(block.x, origin.x)
      assert.ok(Math.abs(block.y - origin.y - offset) <= 1, selector + " offset " + (block.y - origin.y))
    }
    await nested.locator(".cm-lp-callout-title").click()
    await measure(218, 101)
    await nested.getByText("Hidden content").click()
    await nested.waitFor({ state: "detached" })
    assert.equal(await selected(), example.slice(example.indexOf("> [!tip]"), example.indexOf("\n\n> [!info]")))
    await cursor(0)
    await measure(218, 101)
    await outer.locator(".cm-lp-callout-title").first().click()
    assert.ok(Math.abs((await outer.boundingBox()).height - 44.8) < .1)
    assert.equal(await nested.count(), 0)
    await outer.locator(".cm-lp-callout-title").first().click()
    await measure(218, 101)
    assert.equal(await read(), example)
  })

  await t.test("rendered callout bodies preserve nested list, quote and footnote positions", async () => {
    const box = get(".cm-lp-callout-box")
    for (const [body, height, visible] of [
      ["- Foo\n  next\n  - Child\n    more\n- Bar", 203.9, "Foo next Child more Bar"],
      ["2. a\n3. b\n   9. next\n4. d", 179.9, "a b 9. next d"],
      ["- task\n  > quote\n- next", 185.5, "task quote next"],
      ["> first\n>\n> second\n\nend", 180.8, "first second end"],
      ["> - a\n> - b\n>   - c", 155.9, "a b c"],
      ["# Heading\ntext\n## Second", 0, "Heading text Second"],
      ["a[^a] [^a] %%hidden%% ^id\n\n[^a]: note", 0, "a[1] [1-1]"],
    ]) {
      const doc = "x\n\n> [!info] Test\n> " + body.replaceAll("\n", "\n> ") + "\n\ny"
      await mount(doc)
      if (height) assert.ok(Math.abs((await box.boundingBox()).height - height) < 1, body)
      const content = (await box.innerText()).replace("</>", "").trim().replace(/\s+/g," ")
      assert.equal(content, "Test " + visible)
      await mode("source")
      assert.equal(await box.count(), 0)
      assert.equal(await read(), doc)
      await mode("live")
      assert.equal(await box.count(), 1)
      assert.equal(await read(), doc)
    }
  })

  await t.test("list continuations keep quoted blocks indented and nested disclosures editable", async () => {
    const outer = get(".cm-lp-callout-box").first()
    for (const prefix of ["", "  "]) {
      const doc = "x\n\n> [!info]+ Test\n> - a\n> " + prefix + "> [!note]+ Nested\n> > body\n> - next\n\ny"
      await mount(doc)
      const inner = outer.locator(".cm-lp-callout-box")
      const indent = (await inner.boundingBox()).x - (await outer.boundingBox()).x
      assert.ok(Math.abs(indent - 54.2) < 1)
      assert.ok(Math.abs((await outer.boundingBox()).height - 230.3) < 1)
      assert.equal((await inner.innerText()).trim(), "Nested\nbody")
      await inner.locator(".cm-lp-callout-title").click()
      assert.equal((await inner.innerText()).trim(), "Nested")
      assert.match(await outer.innerText(), /next/)
      await inner.locator("button").press("Enter")
      assert.equal((await inner.innerText()).trim(), "Nested\nbody")
      assert.equal(await read(), doc)
    }
  })

  await t.test("passive callout text resolves local references, escapes and multi-line formatting", async () => {
    const body = "> [!info] **Title** &amp; text\n> **one\n> two** and `a\n> b`\n>\n" +
      "> ==mark== [[Page#Heading]] [site][id] [another](\n> local)\n>\n> [id]: https://example.com\n>\n> **unfinished"
    const doc = "x\n\n" + body + "\n\ny"
    await mount(doc)
    const box = get(".cm-lp-callout-box")
    assert.equal(await box.locator(".cm-lp-callout-title").innerText(), "Title & text")
    assert.equal(await box.locator("b").last().innerText(), "one\ntwo")
    assert.equal(await box.locator("code").innerText(), "a b")
    assert.equal(await box.locator("mark").innerText(), "mark")
    assert.match(await box.innerText(), /\*\*unfinished/)
    const wiki = box.locator('[data-lp-target="Page#Heading"]')
    assert.equal(await wiki.innerText(), "Page > Heading")
    await wiki.click()
    await box.getByText("site").click({ button: "middle" })
    await box.getByText("another").press("Enter")
    assert.deepEqual(await page.evaluate(() => events.map(e => e.path ?? e)), ["Page", "https://example.com", "local"])
    assert.equal(await head(), 0)
    await box.getByText("mark").click({ modifiers: ["Alt"] })
    await box.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await read(), doc)
  })

  await t.test("dedenting two list quotes keeps later offsets valid while markup is unfinished", async () => {
    const raw = "> [!info] test\n> * one\n>   > quote\n>     x\n> before <div>\n>1. ordered\n" +
      "> 1. ordered\n> a==\n> \t> word <b>\n> `"
    const doc = "above\n\n" + raw + "\n\nbelow"
    await mount(doc)
    assert.equal(await get(".cm-lp-callout-box").count(), 1)
    await cursor(doc.indexOf("word"))
    await cursor(0)
    assert.equal(await read(), doc)
    await mode("source")
    assert.equal(await read(), doc)
  })

  await t.test("callout footnotes keep their links, numbering and focus when collapsed", async () => {
    const body = "> [!info]+ Title ^[first]\n> Text[^a] and [^A]\n> > [!tip]+ Inner ^[last]\n> > More\n>\n> [^a]: This is **bold**"
    const doc = "x\n\n" + body + "\n\ny"
    await mount(doc)
    const links = get(".cm-lp-callout-note"), notes = get(".cm-lp-callout-notes")
    assert.deepEqual(await links.allTextContents(), ["[1]", "[2]", "[2-1]", "[3]"])
    assert.equal(await notes.locator("li").count(), 3)
    assert.equal(await notes.locator(".cm-lp-note-back").count(), 4)
    assert.equal(await get(".cm-lp-callout-box .cm-lp-callout-notes").count(), 0)
    await links.nth(1).click({ modifiers: ["Shift"] })
    assert.equal(await head(), 0)
    await links.first().press("Enter")
    assert.deepEqual(await links.allTextContents(), ["[1]"])
    assert.ok(await links.first().evaluate(e => e === document.activeElement))
    assert.equal(await notes.locator("li").count(), 3)
    await notes.locator(".cm-lp-note-back").last().click()
    assert.equal(await head(), 0)
    await notes.locator("b").click()
    await notes.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await head(), 3)
    await cursor(0)
    await key.type("more")
    assert.equal(await notes.locator("li").count(), 3)
    assert.equal(await links.first().getAttribute("data-lp-note-id"), "7-1")
    await mode("source")
    assert.equal(await notes.count(), 0)
    await mode("live")
    assert.equal(await read(), "more" + doc)
  })

  await t.test("an empty callout has no disclosure until it has a body", async () => {
    const title = get(".cm-lp-callout-title")
    for (const suffix of ["", "\n>", "\n>  \n> "]) {
      const doc = "x\n\n> [!info]- Title  " + suffix + "\n\ny"
      await mount(doc)
      assert.equal(await title.innerText(), "Title")
      assert.equal(await title.locator("button.cm-lp-callout-icon").count(), 0)
      await title.click()
      await title.waitFor({ state: "detached" })
      assert.equal(await selected(), doc.slice(3, -3))
      assert.equal(await read(), doc)
    }
  })

  await t.test("callout images share inline text with links and footnotes and cancel stale loads", async () => {
    const body = "> [!note]- **Title**\n> ![[sample.svg|125]] &amp; [[Page#Heading]] ^[text]\n> ![[missing.png]]"
    const doc = "x\n\n" + body + "\n\ny"
    const box = get(".cm-lp-callout-box")
    const toggle = box.locator("button.cm-lp-callout-icon")
    await mount(doc)
    await toggle.click()
    const img = box.locator(".cm-lp-image img")
    assert.equal(await img.count(), 1)
    assert.equal(await img.getAttribute("width"), "125")
    assert.equal(await box.locator(".cm-lp-image-grip,.cm-lp-image-tools").count(), 0)
    assert.match(await box.innerText(), /& Page > Heading \[1\]/)
    assert.match(await box.locator(".cm-lp-missing").innerText(), /missing\.png/)
    await img.click()
    await box.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await read(), doc)
    await mount("x\n\n> [!info]+ Title\n> ![[pending.png]] ^[note]\n\ny", { slow: true })
    await toggle.click()
    assert.deepEqual(await page.evaluate(() => events), ["aborted"])
    await page.evaluate(() => completeImage("invalid"))
    assert.equal(await get(".cm-lp-callout-box img[src]").count(), 0)
    assert.equal(await get(".cm-lp-callout-notes li").count(), 1)
  })

  await t.test("a task inside a callout changes just its own symbol after edits above it", async () => {
    const doc = "x\n\n> [!success] Tasks\n> - [ ] one\n>   - [-] two\n> - [x] last\n\ny"
    const tasks = get(".cm-lp-callout-box input")
    await mount(doc)
    assert.deepEqual(await tasks.evaluateAll(list => list.map(el => el.checked)), [false, true, true])
    await key.type("abc")
    await tasks.nth(1).click()
    assert.equal(await read(), "abc" + doc.replace("[-]", "[ ]"))
    assert.equal(await head(), 3)
    await run("undo")
    assert.equal(await read(), "abc" + doc)
    await cursor(0)
    await tasks.first().click()
    assert.equal(await read(), "abc" + doc.replace("[ ]", "[x]"))
    await mount(doc, { readOnly: true })
    assert.equal(await get(".cm-lp-callout-box input:disabled").count(), 3)
    assert.equal(await read(), doc)
  })

  await t.test("code and tables in a callout support copy and links without taking over outer editing", async () => {
    const body = "> [!note]+ Title\n> > ```js\n> > const a = 1\n> >\n> > a\n> > ```\n>\n" +
      "> | Name | Value |\n> |---|---|\n> | **Hi** | [[Compare]] |"
    const doc = "intro\n\n" + body + "\n\nend"
    const box = get(".cm-lp-callout-box")
    await mount(doc)
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async text => events.push(text) } }))
    assert.equal(await box.locator("pre .tok-keyword").innerText(), "const")
    const pre = box.locator("pre"), copy = pre.locator('[aria-label="Copy code"]')
    await pre.hover()
    const block = await pre.boundingBox(), button = await copy.boundingBox()
    assert.ok(button.y >= block.y && button.y + button.height <= block.y + block.height)
    await copy.click()
    assert.equal(await page.evaluate(() => events[0]), "const a = 1\n\na")
    assert.equal(await box.locator("td").count(), 2)
    assert.equal(await box.locator(".cm-lp-row-handle,.cm-lp-column-handle").count(), 0)
    await box.getByText("Compare").click()
    assert.equal(await page.evaluate(() => events[1].path), "Compare")
    assert.equal(await head(), 0)
    await box.locator("td").first().click()
    await box.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await head(), doc.indexOf(">"))
    assert.equal(await get(".cm-lp-cell-editor").count(), 0)
    await cursor(0)
    await box.locator("pre code").click()
    await box.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await read(), doc)
  })

  await t.test("a callout follows lazy text beyond a quoted heading and invalidates reused content", async () => {
    let body = "> [!info]+ Heading\n> ## title\nNext **strong** ^[one]\n> End"
    const doc = () => "x\n\n" + body + "\n\noutside"
    await mount(doc())
    const group = get(".cm-lp-callout-group")
    const strong = group.locator(".cm-lp-callout-text b")
    const note = group.locator(".cm-lp-callout-notes li")
    assert.equal(await group.getAttribute("data-to"), String(body.length + 3))
    assert.equal(await strong.innerText(), "strong")
    assert.match(await note.innerText(), /^one/)
    await page.evaluate(() => {
      const doc = view.state.sliceDoc()
      view.dispatch({ changes: ["strong", "one"].map((text, i) => ({
        from: doc.indexOf(text), to: doc.indexOf(text) + text.length, insert: i ? "two" : "second",
      })) })
    })
    body = body.replace("strong", "second").replace("one", "two")
    assert.equal(await strong.innerText(), "second")
    assert.match(await note.innerText(), /^two/)
    await cursor(body.length + 3)
    assert.equal(await group.count(), 0)
    await cursor(body.length + 4)
    assert.equal(await group.count(), 1)
    await group.locator(".cm-lp-callout-title").click()
    assert.equal(await strong.count(), 0)
    assert.match(await note.innerText(), /^two/)
    await group.locator(".cm-lp-callout-edit").click()
    assert.equal(await selected(), body)
    assert.equal(await read(), doc())
    await mode("source")
    assert.equal(await read(), doc())
  })

  await t.test("a rendered block after a callout stays visible when the title is collapsed", async () => {
    for (const [tail, selector, visible] of [
      ["---\nAfter **bold**", "b", "bold"],
      ["    code\n    next\n> quote", "pre code", "code\nnext"],
      ["word\n==\ntext", ".cm-lp-h1", "word"],
      ["---\n> [!tip]+ Other\n> nested", ".cm-lp-callout-title", "Other"],
    ]) {
      const quote = "> [!info]+ Heading\n> Body\n" + tail
      const doc = "x\n\n" + quote + "\n\ny"
      await mount(doc)
      const group = get(".cm-lp-callout-group")
      const box = group.locator(".cm-lp-callout-box").first()
      const rest = group.locator(".cm-lp-callout-tail")
      assert.equal(await group.getAttribute("data-to"), String(3 + quote.length))
      assert.equal(await box.locator(".cm-lp-callout-tail").count(), 0)
      assert.equal((await rest.locator(selector).innerText()).trim(), visible)
      assert.match(await box.innerText(), /Body/)
      await box.locator(".cm-lp-callout-title").click()
      assert.doesNotMatch(await box.innerText(), /Body/)
      assert.equal((await rest.locator(selector).innerText()).trim(), visible)
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), quote)
      assert.equal(await head(), 3)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a reference definition needs a paragraph boundary in the rendered quote", async () => {
    const box = get(".cm-lp-callout-box")
    const target = box.locator('[data-lp-target="local"]')
    await mount("x\n\n> [!info] T [a]\n> [a]: local\n> [link][a]\n\ny")
    assert.deepEqual(await target.allTextContents(), ["a", "link"])
    for (const continuation of ["[a]: local", "  2. item", "> [!tip]+ nested"]) {
      const body = "> [!info]+ T [a]\n> before\n" + continuation + "\n> after"
      await mount("x\n\n" + body + "\n\ny")
      assert.equal(await box.count(), 1)
      assert.equal(await target.count(), 0)
      assert.equal((await box.innerText()).replace(/\s+/g, " ").trim(),
        "T [a] before " + continuation.replace(/^> /, "").trim() + " after")
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), body)
    }
  })

  await t.test("only an exact underline promotes the previous line inside a callout", async () => {
    const box = get(".cm-lp-callout-box")
    const heading = box.locator(".cm-lp-h2")
    const list = box.locator(".cm-lp-callout-bullet")
    for (const [marker, title, bullet] of [
      ["-", true, false], ["- ", false, true], [" *", false, true], ["--", true, false], ["-- ", false, false],
    ]) {
      const body = "> [!info]+ Test\n> word\n> " + marker + "\nnext"
      await mount("x\n\n" + body + "\n\ny")
      assert.equal(await heading.count(), Number(title), marker)
      assert.equal(await list.count(), Number(bullet), marker)
      if (bullet) assert.equal((await list.innerText()).trim(), "next")
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), body)
    }
  })

  await t.test("rendered note definitions respect paragraphs, hidden code and nested quotes", async () => {
    const box = get(".cm-lp-callout-box")
    const notes = get(".cm-lp-callout-notes li")
    for (const prefix of ["## Part", "---", "```\n> a\n> ```", "> ## Header"]) {
      const body = "> [!info]+ See [^a]\n> " + prefix + "\n> [^a]: response\n> next"
      await mount("x\n\n" + body + "\n\ny")
      assert.equal(await notes.count(), 1, prefix)
      assert.match((await notes.innerText()).replace(/\s+/g, " "), /^response next/)
      assert.doesNotMatch(await box.innerText(), /response/)
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), body)
    }
    await mount("x\n\n> [!info] See [^a]\n> paragraph\n> [^a]: text\n\ny")
    assert.equal(await notes.count(), 0)
    assert.match(await box.innerText(), /text/)
    await mount("x\n\n> [!info] T ^[first]\n> paragraph\n    code ^[literal]\n> text ^[second]\n\ny")
    assert.equal(await notes.count(), 2)
    assert.match(await notes.last().innerText(), /^second/)
    assert.equal((await get(".cm-lp-callout-tail pre code").innerText()).trim(), "code ^[literal]")
  })

  await t.test("quoted fences keep per-line prefixes and a following rule stays a rule", async () => {
    const quote = "> ```js\n> let x = **bold**\n> ```\nAfter"
    const doc = "x\n\n" + quote + "\n\ny"
    await mount(doc)
    for (const value of ["live", "source", "live"]) {
      await mode(value)
      assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["```js", "let x = **bold**", "```"])
      assert.equal(await get(".cm-lp-code-line").count(), 0)
      assert.equal(await get(".cm-lp-quote-hidden").count(), value === "live" ? 3 : 0)
      assert.equal(await read(), doc)
    }
    await cursor(doc.indexOf("let"))
    assert.equal(await get(".cm-lp-quote-hidden").count(), 2)
    assert.equal(await get(".cm-lp-strong").count(), 0)
    await mount("x\n\n> <div>\n> x\n> </div>\n123\n---\nAfter\n\ny")
    assert.equal(await get(".cm-lp-title-line").count(), 0)
    assert.equal(await get(".cm-lp-rule-row").count(), 1)
  })

  await t.test("HTML continuation lines stay outside a callout's disclosure, edit range and notes", async () => {
    const body = "> [!info]+ Heading ^[one]\n> **word** <div onclick='bad()'>start"
    const doc = "x\n\n" + body + "\n> Hello ^[literal]\n> </div>\n\ny"
    const end = 3 + body.length
    await mount(doc)
    const group = get(".cm-lp-callout-group")
    const box = get(".cm-lp-callout-box")
    const after = get(".cm-line").filter({ hasText: "Hello" })
    assert.equal(await group.getAttribute("data-to"), String(end))
    assert.equal(await box.getAttribute("data-to"), String(end))
    assert.equal(await box.locator(".cm-lp-callout-text div").innerText(), "start")
    assert.equal(await box.locator("[onclick]").count(), 0)
    assert.equal(await group.locator(".cm-lp-callout-notes li").count(), 1)
    assert.equal(await after.innerText(), "> Hello ^[literal]")
    await box.locator(".cm-lp-callout-title").click()
    assert.equal(await box.getByText("start").count(), 0)
    assert.equal(await after.innerText(), "> Hello ^[literal]")
    // The title now has native focus. Return to the editor before
    // testing disclosure at the two neighboring Markdown positions.
    await page.evaluate(() => view.focus())
    await cursor(end + 1)
    assert.equal(await group.count(), 1)
    await cursor(end)
    assert.equal(await group.count(), 0)
    await cursor(end + 1)
    await box.locator(".cm-lp-callout-edit").click()
    assert.equal(await selected(), body)
    assert.equal(await head(), 3)
    assert.equal(await read(), doc)
    await mode("source")
    assert.equal(await read(), doc)
  })

  await t.test("a callout stops at its own boundary and applies block HTML rules locally", async () => {
    for (const [body, expected] of [
      ["<div>**first**</div>\n> **next**", "**first** **next**"],
      ["<br>\n> **next**", "**next**"],
      ["</p>\n> **next**", "**next**"],
      ["<span>one\n> two</span> **next**", "one two next"],
      ["<hr>", ""],
    ]) {
      const quote = "> [!info] T\n> " + body
      const doc = "x\n\n" + quote + "\n\n<div>\nOutside\n</div>\n**after**"
      await mount(doc)
      const box = get(".cm-lp-callout-box")
      assert.equal(await box.getAttribute("data-to"), String(3 + quote.length))
      assert.equal((await box.innerText()).replace(/\s+/g, " ").trim(), ("T " + expected).trim())
      assert.equal(await get(".cm-lp-html").last().innerText(), "Outside")
      assert.equal(await get(".cm-lp-strong").last().innerText(), "after")
      if (body === "<hr>") assert.equal(Math.round((await box.boundingBox()).height), 47)
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), quote)
      assert.equal(await read(), doc)
    }
  })

  await t.test("inline HTML controls in rendered prose keep only approved state and host link targets", async () => {
    const elements = "<a href='Note%20A' onclick='bad()'>local</a> " +
      "<a href='https://example.com' target='_blank'>web</a> " +
      "<a href='javascript:bad()'>unsafe</a> <button type='submit' autofocus>press</button>"
    const doc = "x\n\n> [!info] Test\n> " + elements +
      "\n>\n> before <details open ontoggle='bad()'><summary>show</summary>body</details>" +
      "\n>\n> <b>denied</b>\n>\n> <div>denied</div>\n\ny"
    await mount(doc, { denyHTML: true })
    const box = get(".cm-lp-callout-box")
    assert.equal(await box.locator("[href],[onclick],[ontoggle],[autofocus],[target]").count(), 0)
    assert.equal(await box.getByText("unsafe").getAttribute("data-lp-url"), null)
    assert.equal(await box.getByText("unsafe").getAttribute("data-lp-target"), null)
    assert.equal(await box.getByText("press").getAttribute("type"), "button")
    assert.match(await box.innerText(), /<b>denied<\/b>/)
    assert.match(await box.innerText(), /<div>denied<\/div>/)
    await box.getByText("local").click()
    await box.getByText("web").press("Enter")
    assert.deepEqual(await page.evaluate(() => events.map(e => e.path ?? e)), ["Note A", "https://example.com"])
    assert.equal(await box.locator("details").evaluate(el => el.open), true)
    await box.locator("summary").click()
    assert.equal(await box.locator("details").evaluate(el => el.open), false)
    await box.getByText("press").click({ modifiers: ["Shift"] })
    assert.equal(await head(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("closing an HTML block leaves the following Markdown paragraph independent", async () => {
    for (const raw of ["<p>Text</p>", "<div>\nText\n</div>", "<div><div>Text</div></div>"]) {
      const doc = "x\n\n" + raw + "\n**next**\n\ny"
      await mount(doc)
      assert.equal(await get(".cm-lp-html").innerText(), "Text")
      assert.equal(await get(".cm-lp-strong").innerText(), "next")
      await cursor(doc.indexOf("Text"))
      assert.equal(await get(".cm-lp-html").count(), 0)
      assert.equal(await get(".cm-lp-strong").innerText(), "next")
      assert.equal(await read(), doc)
    }
  })

  await t.test("editing a standalone HTML element includes its original horizontal whitespace", async () => {
    for (const [line, selection] of [
      ["  <b>abc</b>   "], ["  <div>text</div>   "], ["  <span>X</span> after", "<span>X</span>"],
    ]) {
      const doc = "x\n\n" + line + "\n\ny"
      const raw = selection ?? line
      await mount(doc)
      const widget = get(".cm-lp-html, .cm-lp-html-inline").first()
      await widget.click({ position: { x: 5, y: 8 } })
      await page.waitForFunction(() => !view.state.selection.main.empty)
      assert.equal(await widget.count(), 0)
      assert.equal(await selected(), raw)
      assert.equal(await head(), doc.indexOf(raw))
      await cursor(0)
      await widget.waitFor({ state: "visible" })
      if (!selection) {
        await cursor(doc.indexOf(line))
        assert.equal(await widget.count(), 0)
        await cursor(doc.indexOf(line) + line.length)
        assert.equal(await widget.count(), 0)
      }
      assert.equal(await read(), doc)
    }
  })

  await t.test("a multi-line element may follow prose while literal tag examples stay editable", async () => {
    for (const prefix of ["- ", "> ", "word **bold** ", "## Heading "]) {
      const doc = "before\n\n" + prefix + "<div>\nHello\n</div> tail\n\n**after**"
      await mount(doc)
      assert.equal(await get(".cm-lp-html").innerText(), "Hello")
      assert.equal(await get(".cm-lp-strong").last().innerText(), "after")
      await cursor(doc.indexOf("Hello"))
      assert.equal(await get(".cm-lp-html").count(), 0)
      assert.equal(await read(), doc)
    }
    for (const example of ["\\<div>", "`<div>`"]) {
      const doc = "x\n\nexample " + example + "\n**bold**\n</div>"
      await mount(doc)
      assert.equal(await get(".cm-lp-html").count(), 0)
      assert.equal(await get(".cm-lp-strong").innerText(), "bold")
      assert.equal(await read(), doc)
    }
  })

  await t.test("word selection and deletion use the same boundaries in HTML, comments and embedded languages", async () => {
    const group = process.platform === "darwin" ? "Alt" : "Control"
    for (const [doc, start, word] of [
      ["<div data-attr='one-two'>value</div>", "one-", "two"],
      ["<!-- text -->", "text ", "-->"],
      ["```js\nlet amount = $value\n```", "$", "value"],
    ]) {
      const pos = doc.indexOf(start) + start.length
      for (const active of ["live", "source"]) {
        await mount(doc)
        await mode(active)
        await cursor(pos + word.length)
        await key.press(group + "+Shift+ArrowLeft")
        assert.equal(await selected(), word)
        assert.equal(await head(), pos)
        await cursor(pos + word.length)
        await key.press(group + "+Backspace")
        assert.equal(await read(), doc.slice(0, pos) + doc.slice(pos + word.length))
        assert.ok(await run("undo"))
        assert.equal(await read(), doc)
      }
    }
  })

  await t.test("arrow keys enter wrapped HTML and preserve the anchor across blank lines", async () => {
    const html = "<span>open\n\nword</span>"
    const doc = "above\n" + html + " okay\nbelow"
    await mount(doc)
    await cursor(5)
    await key.press("Shift+ArrowDown")
    assert.equal(await selected(), "\n" + html)
    assert.equal(await head(), 6 + html.length)
    await cursor(doc.length)
    await key.press("ArrowUp")
    assert.equal(await head(), 6 + html.length)
    await cursor(doc.indexOf("okay"))
    await key.press("Home")
    assert.equal(await head(), 6)
    assert.equal(await read(), doc)
  })

  await t.test("HTML breaks split a line, keep the next paragraph styled and reveal at the exact source range", async () => {
    const doc = "x\n\nfirst<hr title='test'>last\n<br>\n<wbr>\n**next**\n<hr />\n**tail**\n\ny"
    await mount(doc)
    assert.equal(await get(".cm-lp-html hr").count(), 1)
    assert.equal(await get(".cm-lp-html hr").evaluate(el => el.offsetHeight), 2)
    assert.equal(await get(".cm-lp-html-inline br").count(), 1)
    assert.equal(await get(".cm-lp-html-inline wbr").count(), 1)
    assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["next", "tail"])
    await get(".cm-lp-html hr").click()
    await get(".cm-lp-html hr").waitFor({ state: "detached" })
    assert.equal(await selected(), "<hr title='test'>")
    assert.equal(await head(), doc.indexOf("<hr"))
    await mode("source")
    assert.equal(await get(".cm-lp-html-inline").count(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("HTML disclosures toggle independently of editing, including the browser's default summary", async () => {
    const raw = "<details open='false' ontoggle='invalid()'>\n<summary>Title</summary>\n\n" +
      "<p open>**body**</p>\n\n</details>"
    const doc = "x\n\n" + raw + " **after**\n\n<details>More</details>\n\ny"
    await mount(doc)
    const details = get(".cm-lp-html details")
    const opened = () => details.evaluateAll(list => list.map(el => el.open))
    assert.deepEqual(await opened(), [true, false])
    assert.equal(await get(".cm-lp-html [ontoggle], .cm-lp-html p[open]").count(), 0)
    assert.equal(await get(".cm-lp-strong").innerText(), "after")
    await details.first().locator("summary").click()
    assert.deepEqual(await opened(), [false, false])
    await key.press("Enter")
    assert.deepEqual(await opened(), [true, false])
    await details.last().click({ position: { x: 8, y: 8 } })
    await page.waitForTimeout(200)
    assert.deepEqual(await opened(), [true, true])
    assert.equal(await head(), 0)
    await details.first().locator("p").click()
    await details.first().locator("p").waitFor({ state: "detached" })
    assert.equal(await selected(), raw)
    assert.equal(await head(), doc.indexOf(raw))
    await cursor(0)
    assert.deepEqual(await opened(), [true, true])
    await get(".cm-lp-html").first().hover()
    await page.getByRole("button", { name: "Edit this block" }).first().click()
    assert.equal(await selected(), raw)
    assert.equal(await read(), doc)
  })

  await t.test("approved HTML delegates destinations to the host without attaching URLs or form actions", async () => {
    const doc = "x\n\nBefore <a href='https://invalid.test/a?b&amp;c'>Web</a> <a href='Local%20note.md'>Note</a>\n\n" +
      "<div href='other'><a href='javascript:void(0)'>No</a><a href='//invalid.test'>External</a>" +
      "<button type='submit' onclick='invalid()'>Preview</button><img src='no.png'></div>\n\ny"
    await mount(doc)
    assert.equal(await get(".cm-content [href], .cm-lp-html [onclick], .cm-lp-html img").count(), 0)
    assert.equal(await get(".cm-content a[role=link]").count(), 2)
    const web = get(".cm-content a").first()
    await web.click()
    await web.click({ button: "middle" })
    await web.focus()
    await key.press("Enter")
    await page.getByText("Note", {exact:true}).click(modifier)
    assert.deepEqual(await page.evaluate(() => events.map(e => e.path ?? e)), [
      "https://invalid.test/a?b&c", "https://invalid.test/a?b&c", "https://invalid.test/a?b&c", "Local note.md",
    ])
    const button = get(".cm-lp-html button").filter({hasText:"Preview"})
    assert.equal(await button.getAttribute("type"), "button")
    await button.click()
    await page.waitForTimeout(200)
    assert.equal(await head(), 0)
    await mode("source")
    assert.equal(await read(), doc)
  })

  await t.test("approved callout HTML uses the host allowlist and never activates attributes", async () => {
    const doc = "x\n\n> [!info] Test\n> <div onclick='alert(1)'>**literal**</div>\n>\n" +
      "> before <span title='raw'>**formatted**</span> after\n\ny"
    await mount(doc)
    const box = get(".cm-lp-callout-box")
    assert.equal(await box.locator(".cm-lp-html").innerText(), "**literal**")
    assert.equal(await box.locator(".cm-lp-strong").innerText(), "formatted")
    assert.equal(await box.locator("[onclick],[title=raw]").count(), 0)
    await cursor(doc.indexOf("Test"))
    assert.equal(await get(".cm-lp-html, .cm-lp-html-inline").count(), 0)
    await cursor(doc.indexOf("after"))
    assert.equal(await get(".cm-lp-html, .cm-lp-html-inline").count(), 0)
    await cursor(doc.indexOf("literal"))
    assert.equal(await box.count(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("Shift-click crosses a table edge but extends cell text toward a non-editable block", async () => {
    const doc = "above\n\n> [!note] Title\n> block body\n\nmiddle\n\n| A long | Front |\n| ------ | ----- |\n| Bread  | Honey |\n\nbelow\n\n<div>inside html</div>\n\nlast line"
    const cell = get("td").nth(1)
    for (const [anchor, expected] of [[1,0],[doc.length,5]]) {
      await mount(doc)
      await cursor(anchor)
      await cell.click({ position:{x:23,y:12}, modifiers:["Shift"] })
      assert.deepEqual(await page.evaluate(() => cellState()), ["Honey",expected,expected])
      assert.equal(await read(), doc)
    }
    for (const [box, head] of [[".cm-lp-callout-title",0], [".cm-lp-html",5]]) {
      await mount(doc)
      await cell.click()
      await key.press("Home")
      await key.press("ArrowRight")
      await key.press("ArrowRight")
      await get(box).first().click({ modifiers:["Shift"] })
      assert.deepEqual(await page.evaluate(() => cellState()), ["Honey",2,head])
      assert.equal(await read(), doc)
    }
  })

  const point = (word, ratio = .5) => page.evaluate(([word, ratio]) => {
    const walker = document.createTreeWalker(view.contentDOM, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode, i = node.nodeValue.indexOf(word)
      if (i === -1 || getComputedStyle(node.parentElement).visibility === "hidden") continue
      const range = document.createRange()
      range.setStart(node, i)
      range.setEnd(node, i + word.length)
      const box = range.getBoundingClientRect()
      return [box.left + box.width * ratio, box.top + box.height / 2]
    }
    throw new Error("Missing " + word)
  }, [word, ratio])

  await t.test("selecting rendered code survives focus loss and crosses the callout boundary", async () => {
    for (const code of ["> ```text\n> Charlie delta\n> ```", "    Charlie delta"]) {
      const doc = "above\n\n> [!info]+ Heading ^[foot]\n> Alpha **bravo**\n" + code + "\n> Echo\n\nbelow"
      for (const [a, b] of [["Charlie", "delta"], ["bravo", "Charlie"], ["Charlie", "bravo"]]) {
        await mount(doc)
        const source = get("pre code")
        const original = await source.elementHandle()
        const start = await point(a, .35), end = await point(b, .65)
        await page.mouse.move(...start)
        await page.mouse.down()
        await page.mouse.move(...end, { steps: 6 })
        const during = await page.evaluate(() => getSelection().toString())
        await page.mouse.up()
        // The editor updates disclosure after the native drag ends.
        await page.waitForTimeout(100)
        assert.ok(await original.evaluate(node => node.isConnected))
        assert.ok(during.includes(a === "bravo" || b === "bravo" ? "vo" : "lie del"))
        assert.equal(await page.evaluate(() => getSelection().toString()), during)
        assert.equal(await selected(), "")
        assert.equal(await read(), doc)
      }
    }
  })

  await t.test("a drag between callout prose and footnotes preserves native paragraph breaks", async () => {
    const doc = "above\n\n> [!info]+ Heading ^[one]\n> Alpha **bravo**\n> second row\n>\n> delta [^x]\n" +
      "> - bullet\n> > [!tip]+ Nested\n> > inner\n>\n> Omega\n>\n> [^x]: foot **bold**\n\nbelow"
    const start = "Alpha", end = "bold"
    for (const reverse of [false, true]) {
      await mount(doc)
      await get(".cm-lp-callout-notes").waitFor()
      const a = await point(start, .01), b = await point(end, .99)
      await page.mouse.move(...(reverse ? b : a))
      await page.mouse.down()
      await page.mouse.move(...(reverse ? a : b), { steps: 6 })
      await page.mouse.up()
      await page.waitForTimeout(175)
      assert.equal(await page.evaluate(() => getSelection().toString()),
        "Alpha bravo\nsecond row\n\ndelta [2]\n\nbullet\nNested\ninner\n\nOmega\n\none↩︎\nfoot bold")
      assert.equal(await selected(), "")
      assert.equal(await head(), 0)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a hidden Setext underline and local definition keep the following line clickable", async () => {
    const doc = "above\n\n> [!info] Title\n> Heading\n> ---\n>\n> See [^x]\n>\n> [^x]: note\n\nbelow"
    await mount(doc)
    await get(".cm-lp-callout-notes").waitFor()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const [top, expected] = await page.evaluate(() => {
      const pos = view.state.doc.line(view.state.doc.lines).from
      return [view.documentTop + view.lineBlockAt(pos).top, view.contentDOM.lastElementChild.getBoundingClientRect().top]
    })
    assert.ok(Math.abs(top - expected) < 1)
    await page.mouse.click(...await point("below", .98))
    assert.equal(await head(), doc.length)
    assert.equal(await read(), doc)
  })

  await t.test("Shift-click after collapsing a title keeps the native anchor in that title", async () => {
    const doc = "above\n\n> [!info]+ Heading ^[one]\n> Body [^x]\n>\n> [^x]: foot **bold**\n\nbelow"
    await mount(doc)
    await page.mouse.click(...await point("Heading", .01))
    await get(".cm-lp-callout-icon[aria-expanded=false]").waitFor()
    await key.down("Shift")
    try {
      await page.mouse.click(...await point("foot", .98))
    } finally { await key.up("Shift") }
    assert.equal(await page.evaluate(() => getSelection().toString()), "Heading [1]\none↩︎\nfoot")
    assert.equal(await read(), doc)
    assert.equal(await head(), 0)
  })

  await t.test("callout text selection stays native and drags from outside snap to the block edges", async () => {
    const doc = "above\n\n> [!info] Title\n> Body one\n> Body two\n\nbelow"
    const callout = get(".cm-lp-callout-box").first()
    const drag = async (from, to) => {
      await page.mouse.move(...from)
      await page.mouse.down()
      await page.mouse.move(...to, { steps: 5 })
      await page.mouse.up()
    }
    await mount(doc)
    await drag(await point("Body one", .25), await point("Body two", .75))
    await page.waitForTimeout(210)
    assert.equal(await selected(), "")
    assert.match(await page.evaluate(() => getSelection().toString()), /one\nBody/)
    // The block owns the native selection. A copy, cut or paste must
    // never fall through to the cursor in the first line of the note.
    for (const type of ["copy","cut","paste"]) {
      const handled = await page.evaluate(type => {
        const data = new DataTransfer()
        if (type === "paste") data.setData("text/plain", "replacement")
        const event = new ClipboardEvent(type, { bubbles:true, cancelable:true, clipboardData:data })
        document.activeElement.dispatchEvent(event)
        return [event.defaultPrevented, data.getData("text/plain")]
      }, type)
      assert.deepEqual(handled, [false, type === "paste" ? "replacement" : ""])
      assert.equal(await read(), doc)
    }
    for (const command of ["Delete","Backspace","Enter","ArrowDown","Shift+ArrowLeft"]) {
      await key.press(command)
      assert.equal(await read(), doc)
      assert.equal(await head(), 0)
    }
    assert.equal(await callout.count(), 1)
    assert.equal(await read(), doc)
    await mount(doc)
    await page.mouse.dblclick(...await point("Body one", .2))
    await page.waitForTimeout(210)
    assert.equal(await page.evaluate(() => getSelection().toString()), "Body")
    assert.equal(await selected(), "")
    for (const [start, end, position] of [
      ["above", "Title", doc.indexOf(">")], ["above", "Body two", doc.indexOf("\n\nbelow")],
      ["below", "Title", doc.indexOf(">")], ["below", "Body two", doc.indexOf("\n\nbelow")],
    ]) {
      await mount(doc)
      await drag(await point(start), await point(end))
      await callout.waitFor({ state: "detached" })
      assert.equal(await head(), position, start + " to " + end)
      assert.equal(await read(), doc)
    }
    const nested = "above\n\n> [!tip]+ Try\n> Body\n> > [!warning]- Details\n> > nested\n\nbelow more text\n\nend"
    await mount(nested)
    await page.mouse.click(...await point("below", .43))
    assert.equal(await head(), nested.indexOf("below") + 2)
    assert.equal(await read(), nested)
  })

  await t.test("tab stops follow list labels and preserve incomplete indentation groups", async () => {
    for (const source of [false, true]) {
      await mount("a\n \t\tb")
      if (source) await mode("source")
      assert.equal(await get(".cm-lp-indent").count(), 1)
      assert.equal(await get(".cm-line").last().evaluate(row => getComputedStyle(row).textIndent), "-54px")

      const doc = "- a\tb\n  b\tc\n \t- [x] foo"
      await mount(doc)
      if (source) await mode("source")
      assert.deepEqual(await page.evaluate(() => Array.from(view.contentDOM.children, row =>
        [getComputedStyle(row).tabSize, Math.round(row.getBoundingClientRect().height)])),
        [["36px", 26], ["36px", 25], ["4", 24]])
      assert.equal(await get(".cm-lp-task").count(), 0)
      assert.equal(await get(".cm-line").last().evaluate(row => getComputedStyle(row).textIndent), "-53px")
      assert.equal(await read(), doc)
    }
    await mount("_a\n \tb_\nnext")
    await cursor(6)
    await key.press("ArrowDown")
    assert.equal(await head(), 11)
  })

  await t.test("blur conceals markup without changing the selection, direction, source or history", async () => {
    const doc = "# Title\n\n**bold**\n\n> [!info] Sample\n> Here is the body\n\n---\n\n```js\nconst a = 1\n```"
    const ranges = [[3, 3], [15, 11], [doc.indexOf("body"), doc.indexOf("---") + 2], [doc.indexOf("const"), doc.indexOf("const")]]
    const preview = ".cm-lp-callout-box, .cm-lp-rule-row hr, [aria-label='Copy code']"
    const offsets = () => page.evaluate(() => disclosure())
    await mount(doc)
    await page.evaluate(r => selectRanges(...r), ranges)
    for (const source of [false, true]) {
      if (source) await mode("source")
      assert.deepEqual(await offsets(), [ranges, ranges, ranges])
      assert.equal(await get(preview).count(), 0)
      await page.evaluate(() => view.contentDOM.blur())
      await page.waitForFunction(() => disclosure()[2].length === 0)
      assert.deepEqual(await offsets(), [ranges, ranges, []])
      assert.equal(await get(preview).count(), source ? 0 : 3)
      assert.equal(await get(".cm-line").first().innerText(), source ? "# Title" : "Title")
      assert.equal(await get(".cm-line").nth(2).innerText(), source ? "**bold**" : "bold")
      await page.evaluate(() => view.focus())
      assert.deepEqual(await offsets(), [ranges, ranges, ranges])
      assert.equal(await get(preview).count(), 0)
      assert.equal(await get(".cm-line").first().innerText(), "# Title")
      assert.equal(await get(".cm-line").nth(2).innerText(), "**bold**")
      assert.equal(await read(), doc)
      assert.equal(await run("undo"), false)
    }
  })

  await t.test("a native Shift-selection into a callout excludes HTML controls and unrevealed fences", async () => {
    for (const [body, start, expected] of [
      ["<details open><summary>Test</summary>Content</details>", "last line", "\n\nTest\nContent\n\nlas"],
      ["```js\nconst answer = 42\n```", "answer", "\n\nJavaScript\nconst an"],
    ]) {
      const doc = "above\n\n> [!tip] Sample\n> Here is the body\n\n" + body + "\n\nlast line"
      await mount(doc)
      await page.mouse.click(...await point(start, .35))
      await page.waitForFunction(() => disclosure()[1][0][0] === disclosure()[0][0][0])
      const before = await head()
      await key.down("Shift")
      try { await page.mouse.click(...await point("body", .65)) }
      finally { await key.up("Shift") }
      await page.waitForFunction(() => !view.hasFocus && !disclosure()[2].length)
      assert.equal(await page.evaluate(() => getSelection().toString()), expected)
      assert.equal(await selected(), "")
      assert.equal(await head(), before)
      assert.equal(await read(), doc)
    }
  })

  await t.test("word and line selections retain source boundaries beside hidden tags and labels", async () => {
    const syntax = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    for (const [doc, start, shortcut, expected] of [
      ["[^abc]: hello", 8, "Shift+ArrowLeft", 7],
      ["[^abc]: hello", 8, "Shift+ArrowUp", 2],
      ["[^abc]: hello", 8, "Shift+Home", 0],
      ["*a #tag b*", 5, "Shift+End", 10],
      ["*a #tag b*", 5, "Shift+ArrowDown", 9],
      ["*a #tag b*", 5, "Shift+ArrowUp", 1],
      ["*a #tag b*", 5, "Shift+Home", 0],
      ["*a #tag b*", 1, "Shift+ArrowDown", 10],
      ["*a #tag b\n next*", 9, "Shift+ArrowUp", 0],
      ["^[unfinished *note*", 0, syntax + "+ArrowRight", 2],
      ["*a word\n next*", 2, syntax + "+ArrowRight", 7],
      ["*a word\n next*", 12, "Shift+" + syntax + "+ArrowLeft", 9],
      ["[id]: url\nnext", 6, syntax + "+ArrowRight", 9],
      ["next`", 2, syntax + "+ArrowRight", 4],
      ["next`", 2, "Shift+" + syntax + "+ArrowRight", 5],
      ["next`", 2, "End", 5],
    ]) {
      await mount(doc)
      await cursor(start)
      await key.press(shortcut)
      const anchor = shortcut.startsWith("Shift+") ? start : expected
      const range = await page.evaluate(() => {
        const { anchor, head } = view.state.selection.main
        return [anchor, head]
      })
      assert.deepEqual(range, [anchor, expected], JSON.stringify([doc, start, shortcut]))
      assert.equal(await read(), doc)
    }
    await mount("x ***one\n two*** end")
    await cursor(5)
    await key.press("Shift+ArrowDown")
    assert.equal(await page.evaluate(() => view.state.selection.main.anchor), 5)
    assert.equal(await read(), "x ***one\n two*** end")
    await mount("*a word\n next*")
    await cursor(8)
    assert.deepEqual(await get(".cm-line").allTextContents(), ["a word", " next"])
    await key.press("ArrowRight")
    assert.equal(await get(".cm-line").last().textContent(), " next*")
  })

  await t.test("empty labels keep a visible insertion point and definitions reveal their whole destination", async () => {
    const syntax = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    for (const [label, expected, start, end] of [
      ["[](local.md)", "[]", 0, 2],
      ["[](https://example.test)", "[]", 0, 2],
      ["[][id]", "[]", 0, 2],
      ["[x]()", "x", 3, 5],
      ["[x][]", "x", 3, 5],
      ["[[]]", "[[]]", 0, 2],
      [" [id]: file.md \"title\"", " id ", 7, 22],
    ]) {
      const doc = "x\n\n" + label
      await mount(doc)
      assert.equal(await get(".cm-line").last().textContent(), expected, label)
      await cursor(3 + start)
      await key.press("Shift+" + syntax + "+ArrowRight")
      assert.equal(await selected(), label.slice(start, end))
      assert.equal(await head(), 3 + end)
      await mode("source")
      assert.equal(await get(".cm-line").last().textContent(), label)
      assert.equal(await read(), doc)
    }
    await mount("x\n\n[](local.md)")
    await cursor(4)
    await key.type("name")
    await cursor(0)
    assert.equal(await get(".cm-lp-internal").textContent(), "name")
    assert.equal(await read(), "x\n\n[name](local.md)")
    assert.ok(await run("undo"))
    assert.equal(await read(), "x\n\n[](local.md)")
    await mount("")
    await key.type("[[")
    assert.equal(await read(), "[[]]")
    await key.type("My")
    await get(".cm-tooltip-autocomplete li").first().click()
    assert.equal(await read(), "[[My Note#Title|Alias]]")
  })

  await t.test("a newline in a link never hides a line break or disables editing", async () => {
    const doc = "top\n\n[title](local.md)\n\nend"
    await mount(doc)
    await cursor(doc.indexOf("local.md"))
    await key.press("Enter")
    const split = doc.replace("](local", "](\nlocal")
    assert.equal(await read(), split)
    await cursor(0)
    assert.deepEqual(await get(".cm-line").allTextContents(), ["top", "", "title(", "local.md)", "", "end"])
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), split.split("\n"))
    await mode("live")
    assert.ok(await run("undo"))
    assert.equal(await read(), doc)
    await cursor(0)
    await get(".cm-lp-internal").click()
    assert.ok(await page.evaluate(() => events.some(e => e.path === "local.md")))

    for (const [markdown, visible] of [
      ["[one\ntwo](url)", "[one\ntwo](url)"],
      ["[t](x\n)", "t(x\n)"],
      ["[t](x\n 'title')", "t(x\n 'title')"],
      ["[one\n **two**](url)", "[one\n two](url)"],
      ["[ref][id\nother]", "ref[id\nother]"],
      ["[a](\n  https://a\n)", "a(\n  https://a\n)"],
    ]) {
      const original = "top\n\n" + markdown + "\n\nend"
      await mount(original)
      assert.deepEqual(await get(".cm-line").allTextContents(), ["top", "", ...visible.split("\n"), "", "end"])
      await mode("source")
      assert.deepEqual(await get(".cm-line").allTextContents(), original.split("\n"))
      await mode("live")
      assert.equal(await read(), original)
    }
  })

  await t.test("footnotes after a paragraph, unfinished notes and nested link brackets keep distinct targets", async () => {
    const doc = "Intro\n\nword[^item]\n[^item]:**answer**\n    details\n\n  [^other]: outside\n\n^[a [link](https://a) and [[t|alias]] with `]` and \\] here]\n\n^[unfinished *text*\nnext"
    await mount(doc)
    const line = i => get(".cm-line").nth(i).textContent()
    assert.equal(await get("[data-definition]").count(), 1)
    assert.equal(await line(3), "itemanswer")
    assert.equal(await line(6), "  [^other]: outside")
    assert.equal(await line(8), "^[a link and alias with ] and ] here]")
    assert.equal(await line(10), "^[unfinished text")
    assert.equal(await get(".cm-lp-note").last().textContent(), "^[unfinished text")
    await get("[data-lp-note]").first().click(modifier)
    assert.equal(await head(), doc.indexOf("[^item]:"))
    assert.equal(await line(3), "[^item]:**answer**")
    await get("[data-definition]").click(modifier)
    assert.equal(await head(), doc.indexOf("[^item]"))
    await cursor(doc.indexOf("alias"))
    assert.equal(await line(8), doc.split("\n")[8])
    await mode("source")
    assert.equal(await read(), doc)
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
  })

  await t.test("tags in styled text reveal the touching delimiters on each side of an italic run", async () => {
    const doc = "x\n\n*a #tag b*\n\n__a #tag__\n\n^[a #tag] and ^[#tag]"
    await mount(doc)
    const line = i => get(".cm-line").nth(i).textContent()
    assert.equal(await line(4), "a tag")
    assert.equal(await line(6), "^[a tag] and ^[#tag]")
    for (const [pos, text] of [[0,"*a #tag b"],[4,"*a #tag b"],[5,"a tag b"],[6,"a tag b"],[7,"a tag b*"],[10,"a tag b*"]]) {
      await cursor(3 + pos)
      assert.equal(await line(2), text)
    }
    await cursor(doc.indexOf("tag__") + 1)
    assert.equal(await line(4), "__a #tag__")
    assert.equal(await read(), doc)
  })

  await t.test("language tokens, disclosure, named and inline notes, images and exact Source", async () => {
    await mount(example)
    assert.equal(await get(".tok-keyword").textContent(), "const")
    assert.equal(await get(".cm-lp-note").count(), 3)
    await get("[data-lp-note]").first().click(modifier)
    assert.equal(await head(), example.indexOf("[^id]:"))
    await get("[data-definition]").click(modifier)
    assert.equal(await head(), example.indexOf("[^id]"))
    await page.waitForFunction(() => document.querySelector(".cm-lp-image img")?.naturalWidth)
    assert.equal(await get(".cm-lp-image img").getAttribute("width"), "240")
    assert.match(await get(".cm-lp-missing").innerText(), /missing.png/)
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), example.split("\n"))
    assert.equal(await read(), example)
    assert.ok(await page.evaluate(() => events.includes("aborted")))
    await mode("live")
    await mount("Start\n\n![Logo|50x60](logo.png)\n\n```\n[[ignore]] [^x] ==text==\n```")
    assert.equal(await get(".cm-lp-image img").getAttribute("height"), "60")
    assert.equal(await get(".cm-lp-internal,.cm-lp-note,.cm-lp-highlight").count(), 0)
  })

  await t.test("editing a heading rechecks whether the following indented lines are code", async () => {
    const suffix = "\n    **strong**\n\tand *more*\n\n## Next\n" + "text ".repeat(45)
    const doc = "# Title" + suffix
    const content = () => get(".cm-line").nth(1).textContent()
    await mount(doc)
    assert.equal(await content(), "    **strong**")
    await page.evaluate(() => view.dispatch({ changes: { from: 0, to: 2, insert: "> " }, userEvent: "input" }))
    assert.equal(await content(), "    strong")
    await mode("source")
    assert.equal(await content(), "    **strong**")
    await mode("live")
    assert.equal(await content(), "    strong")
    await run("undo")
    assert.equal(await content(), "    **strong**")
    assert.equal(await read(), doc)
    await run("redo")
    assert.equal(await content(), "    strong")
    for (const [prefix, code] of [["***", false], ["<!-- comment -->", false], ["<div>text</div>", false],
      ["Title\n---", true], ["~~~\ntext\n~~~", true]]) {
      await mount("start\n\n" + prefix + suffix)
      assert.equal(await get(".cm-lp-strong").count() > 0, !code, prefix)
      assert.equal(await read(), "start\n\n" + prefix + suffix)
    }
  })

  await t.test("definitions keep exact indent levels, styled text and short-tab cursor stops", async () => {
    const move = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    for (const label of ["[id]:", "[^id]:"]) {
      const doc = "x\n\n" + label + " **answer**\n\tplain\n\n    *extra*\n     **outside**\nend"
      await mount(doc)
      const rows = get(".cm-line")
      const style = () => rows.evaluateAll(lines => lines.slice(2).map(el => {
        const css = getComputedStyle(el)
        return [css.fontSize, css.textIndent]
      }))
      assert.deepEqual(await rows.allTextContents(), ["x", "", "id answer", "\tplain", "", "    extra", "     outside", "end"])
      const expected = [["14px", "0px"], ["14px", "-31px"], ["14px", "0px"], ["14px", "-31px"], ["16px", "-40px"], ["16px", "0px"]]
      assert.deepEqual(await style(), expected)
      const end = doc.indexOf("\n\t")
      await cursor(end)
      await key.press("Shift+" + move + "+ArrowRight")
      assert.equal(await selected(), "\n\tplain")
      await key.press(move + "+ArrowLeft")
      assert.equal(await head(), end + 1)
      await mode("source")
      assert.deepEqual(await rows.allTextContents(), doc.split("\n"))
      assert.deepEqual(await style(), expected)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a callout under an empty definition previews code and edits exactly its indented source", async () => {
    const body = "    > [!info]+ Top\n    > **child**"
    for (const label of ["[file]:", "[^n]:"]) {
      const prefix = "begin\n\n" + label + "\n"
      const doc = prefix + body + "\n\noutside"
      await mount(doc)
      const block = get(".cm-lp-callout-standalone")
      assert.equal(await block.locator("pre code").textContent(), "> [!info]+ Top\n> **child**\n")
      await block.hover()
      const edit = block.locator(".cm-lp-callout-edit")
      const copy = block.locator("pre button")
      const a = await edit.boundingBox(), b = await copy.boundingBox()
      assert.ok(a && b && (a.x + a.width <= b.x || b.x + b.width <= a.x))
      await edit.click()
      assert.equal(await selected(), body)
      assert.equal(await head(), prefix.length)
      await key.type("replacement")
      assert.equal(await read(), prefix + "replacement\n\noutside")
      await run("undo")
      assert.equal(await read(), doc)
    }
  })

  await t.test("a fence at the quote margin keeps literal lines across implicit and explicit quotes", async () => {
    const doc = "x\n\n> ```js\n**strong**\n> ~~~\n**plain**"
    await mount(doc)
    const rows = get(".cm-line")
    assert.equal(await get(".cm-lp-code-line").count(), 0)
    assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["```js", "**strong**", "~~~"])
    assert.equal(await rows.nth(5).textContent(), "plain")
    await cursor(doc.indexOf("strong"))
    assert.equal(await rows.nth(3).textContent(), "**strong**")
    await mode("source")
    assert.deepEqual(await rows.allTextContents(), doc.split("\n"))
    await mode("live")
    assert.equal(await read(), doc)
  })

  await t.test("quoted backtick runs leave ordinary styles and single-backtick code editable", async () => {
    const doc = "x\n\n> one ``**strong**`` and `code`\n> - ``*italic*``"
    await mount(doc)
    assert.equal(await get(".cm-lp-strong").textContent(), "strong")
    assert.equal(await get(".cm-lp-em").textContent(), "italic")
    assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["code"])
    assert.ok((await get(".cm-line").nth(2).textContent()).includes("``strong``"))
    await cursor(doc.indexOf("strong"))
    assert.ok((await get(".cm-line").nth(2).textContent()).includes("``**strong**``"))
    assert.equal(await read(), doc)
  })

  await t.test("a heading inside an open quoted code span keeps its fold and heading metrics", async () => {
    const doc = "x\n\n> ```\n## Some ##\nAfter\n\nend"
    await mount(doc)
    const start = doc.indexOf("Some"), row = get(".cm-lp-title-2")
    await cursor(doc.indexOf(">"))
    await key.press("ArrowDown")
    assert.equal(await head(), start)
    assert.equal(await row.evaluate(el => getComputedStyle(el).fontSize),
      await row.locator(".cm-lp-code").first().evaluate(el => getComputedStyle(el).fontSize))
    await row.locator(".cm-lp-fold").click()
    assert.deepEqual(await page.evaluate(() => folded()), [[doc.indexOf("\nAfter"), doc.length]])
    await run("unfoldAll")
    await mode("source")
    assert.equal(await row.textContent(), "## Some ##")
    assert.equal(await read(), doc)
  })

  await t.test("indented list fences honor the label width, mixed tabs and lazy prose", async () => {
    for (const [prefix, indent, fenced] of [["   - task", "    ", true], ["   123. wide", "\t  ", true],
      ["- [ ] task", "    ", true], ["- item", " \t", false], ["  - item\nlazy", "    ", false], ["****", "    ", false]]) {
      const doc = prefix + "\n" + indent + "```js\n**strong**\n" + indent + "```\nAfter"
      await mount(doc)
      await cursor(doc.length)
      assert.equal(await get(".cm-lp-code-line").count(), fenced ? 3 : 0, doc)
      assert.equal(await get(".cm-lp-strong").count(), 0, doc)
      await mode("source")
      assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"), doc)
      assert.equal(await read(), doc)
    }
  })

  await t.test("styles across a quote reveal one row at a time and stop at the right marker", async () => {
    const doc = "x\n\n**first\n> last**word\n\nend"
    await mount(doc)
    const quote = doc.indexOf(">"), end = doc.lastIndexOf("**")
    const rows = get(".cm-line")
    const styles = () => get(".cm-lp-strong").allTextContents()
    assert.deepEqual(await styles(), ["first", "> last"])
    await cursor(doc.indexOf("first"))
    assert.deepEqual((await rows.allTextContents()).slice(2, 4), ["**first", "> lastword"])
    await cursor(quote)
    assert.equal(await rows.nth(3).textContent(), "> lastword")
    for (const [anchor, head] of [[quote, end], [end, quote]]) {
      await page.evaluate(selection => view.dispatch({ selection }), { anchor, head })
      assert.equal(await selected(), "> last")
      assert.deepEqual((await rows.allTextContents()).slice(2, 4), ["first", "> last**word"])
    }
    await cursor(0)
    await page.evaluate(() => view.dispatch({ changes: { from: 3, to: 5 }, userEvent: "delete" }))
    assert.deepEqual(await styles(), ["word"])
    await run("undo")
    await cursor(0)
    assert.deepEqual(await styles(), ["first", "> last"])
    await mode("source")
    assert.deepEqual(await rows.allTextContents(), doc.split("\n"))
    assert.deepEqual(await styles(), ["**first", "> last**"])
    assert.equal(await read(), doc)
  })

  await t.test("a shared opener can close inside nested quotes, across blank prefixes and beside another style", async () => {
    const move = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    const doc = "x\n\n***a\n>  \n> > b**c*\n\nend"
    await mount(doc)
    const rows = get(".cm-line")
    assert.equal(await rows.nth(4).textContent(), "> > bc")
    assert.equal(await rows.nth(4).locator(".cm-lp-strong").textContent(), "> > b")
    assert.equal(await rows.nth(4).locator(".cm-lp-em").textContent(), "> > bc")
    await cursor(doc.indexOf(">  "))
    await key.press("Shift+" + move + "+ArrowRight")
    assert.equal(await selected(), ">  ")
    await cursor(doc.indexOf("c*"))
    assert.equal(await rows.nth(4).textContent(), "> > b**c*")
    assert.equal(await read(), doc)
  })

  await t.test("a single space joins the checkbox to the marker and extra spaces preserve the bullet", async () => {
    const doc = "x\n\n- [ ] one\n-  [ ] two\n-\t[ ] three\n\nend"
    await mount(doc)
    const rows = get(".cm-line")
    for (let i = 0; i < 3; i++) {
      const row = rows.nth(i + 2)
      assert.equal(await row.locator(".cm-lp-bullet").count(), i ? 1 : 0)
      await row.locator("input.cm-lp-task").click()
      const at = doc.indexOf(["one", "two", "three"][i]) - 3
      assert.equal(await read(), doc.slice(0, at) + "x" + doc.slice(at + 1))
      await run("undo")
      await cursor(0)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a syntax selection crosses adjacent HTML comments and leaves trailing Markdown independent", async () => {
    const comments = "<!--one--><!--two-->"
    const doc = "x\n\n" + comments + " **bold**\nend"
    const move = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    await mount(doc)
    await cursor(3)
    await key.press("Shift+" + move + "+ArrowRight")
    assert.equal(await selected(), comments)
    assert.equal(await get(".cm-lp-strong").textContent(), "bold")
    await mode("source")
    assert.equal(await get(".cm-lp-strong").textContent(), "**bold**")
    assert.equal(await read(), doc)
  })

  await t.test("inline code keeps its middle inset and a list fence does not add a second inset", async () => {
    const doc = "x\n\nrun ```here\nnormal\nend``` tail\n\n- abc\n  ```js\n  x\n  ```\nend"
    await mount(doc)
    const code = get(".cm-line").nth(3).locator(".cm-lp-code")
    const inset = locator => locator.evaluate(el => parseFloat(getComputedStyle(el).paddingInlineStart))
    await cursor(doc.indexOf("normal"))
    for (const display of ["live", "source"]) {
      await mode(display)
      assert.equal(await code.textContent(), "normal")
      assert.ok(await inset(code) > 0)
      assert.equal(await inset(get(".cm-lp-list-code").nth(1)), 0)
      assert.equal(await read(), doc)
    }
  })

  await t.test("HTML comments protect literal lines and release the closing line back to Markdown", async () => {
    const move = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    for (const prefix of ["", "# title ", "- [ ] ", "> ", "[id]: ", "[^note]: "]) {
      const doc = "x\n\n" + prefix + "<!--one--><!--two\n*literal*\n\n    end--> **after**\n\nlast"
      const end = doc.indexOf("--> **") + 3
      await mount(doc)
      assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["after"], prefix)
      assert.equal(await get(".cm-lp-em").count(), 0, prefix)
      if (prefix === "- [ ] ") assert.equal(await get(".cm-lp-task").count(), 1)
      if (prefix === "# title ") assert.equal(await get(".cm-line").nth(2).locator(".cm-lp-fold").count(), 1)
      await cursor(doc.indexOf("end-->"))
      await key.press("Shift+" + move + "+ArrowRight")
      assert.equal(await selected(), "end-->")
      await cursor(end)
      await key.press("Backspace")
      assert.equal(await get(".cm-lp-strong").count(), 0, prefix)
      assert.equal(await read(), doc.slice(0, end - 1) + doc.slice(end))
      await run("undo")
      await cursor(0)
      assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["after"], prefix)
      await mode("source")
      assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
      assert.equal(await read(), doc)
    }
  })

  await t.test("outdenting a continuation changes the next code boundary while keeping tab offsets", async () => {
    for (const text of ["- a\n  child", "- a\n  - b\n  child", "- [ ] %%a\n  child%%"]) {
      const doc = "x\n\n" + text + "\n\n\t**next**\nend"
      const at = doc.indexOf("  child")
      await mount(doc)
      assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["next"], text)
      await page.evaluate(at => view.dispatch({ changes: { from: at, to: at + 2 }, userEvent: "delete" }), at)
      assert.equal(await read(), doc.replace("  child", "child"))
      assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["**next**"], text)
      assert.equal(await get(".cm-lp-strong").count(), 0)
      await run("undo")
      await cursor(0)
      assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["next"], text)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a numbered label reveals from its first digit through all separator spaces", async () => {
    for (const separator of [" ", "  ", "   "]) {
      const doc = "x\n\n- outer\n    12." + separator + "**inside**"
      const number = doc.indexOf("12.")
      await mount(doc)
      const row = get(".cm-line").last()
      await cursor(number - 1)
      assert.equal(await row.textContent(), "    12." + separator + "inside")
      for (let at = number; at <= doc.indexOf("**"); at++) {
        await cursor(at)
        assert.equal(await row.textContent(), doc.split("\n").at(-1))
      }
      await key.press("Shift+ArrowLeft")
      assert.equal(await selected(), " ")
      assert.equal(await read(), doc)
    }
  })

  await t.test("blank lines restart the first token of indented code", async () => {
    const doc = "x\n\n    text\n    [[literal]]\n\n    [[target]]\nend"
    await mount(doc)
    const row = get(".cm-line").nth(5)
    assert.equal(await row.textContent(), "    target]]")
    await cursor(doc.indexOf("target"))
    assert.equal(await row.textContent(), "    [[target]]")
    await cursor(0)
    assert.equal(await get(".cm-line").nth(3).textContent(), "    [[literal]]")
    assert.equal(await read(), doc)
  })

  await t.test("revealing inline code removes the inset from later spans on that line only", async () => {
    const doc = "x\n\n`one` and `two` and `three`\nnext `four`"
    await mount(doc)
    const padded = () => get(".cm-lp-code:not(.cm-lp-raw-code)").evaluateAll(els =>
      els.map(el => parseFloat(getComputedStyle(el).paddingInlineStart) > 0))
    assert.deepEqual(await padded(), [true, true, true, true])
    await cursor(doc.indexOf("two"))
    assert.deepEqual(await padded(), [true, false, false, true])
    await cursor(doc.indexOf("one"))
    assert.deepEqual(await padded(), [false, false, false, true])
    await cursor(0)
    assert.deepEqual(await padded(), [true, true, true, true])
    assert.equal(await read(), doc)
  })

  await t.test("wiki delimiters in adjacent code paragraphs reveal locally and never become links", async () => {
    const doc = "x\n\n    [[first]]\n\n    [[next|Name]]\nend"
    await mount(doc)
    const row = get(".cm-line").nth(4)
    assert.equal(await row.textContent(), "    [[nextName")
    await cursor(doc.indexOf("    [[next"))
    assert.equal(await row.textContent(), "    [[next|Name]]")
    assert.equal(await get(".cm-line").nth(2).textContent(), "    first]]")
    assert.equal(await get(".cm-lp-internal").count(), 0)
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await read(), doc)
  })

  await t.test("the first token after indented code keeps its brackets without affecting later links", async () => {
    const doc = "x\n\n    code\n[[target]]\n\nnext [[target]]"
    await mount(doc)
    assert.equal(await get(".cm-line").nth(3).textContent(), "[[target]]")
    assert.equal(await get(".cm-line").nth(5).textContent(), "next target")
    await cursor(doc.lastIndexOf("target"))
    assert.equal(await get(".cm-line").nth(5).textContent(), "next [[target]]")
    assert.equal(await read(), doc)
  })

  await t.test("an unindented HTML comment body preserves the list margin on the following code row", async () => {
    const doc = "x\n\n- <!--hi\nx-->\n\n  \t**after**\n\nend"
    await mount(doc)
    const row = get(".cm-line").nth(5)
    assert.equal(await row.textContent(), "  \t**after**")
    assert.equal(await row.evaluate(el => el.classList.contains("cm-lp-list-continuation")), true)
    await cursor(doc.indexOf("\n\nend") + 1)
    await key.press("ArrowUp")
    assert.equal(await head(), doc.indexOf("  \t"))
    assert.equal(await read(), doc)
  })

  await t.test("closing bold in a lazy quote does not reopen it in a nested quote", async () => {
    const doc = "x\n\n**a\n> word**next\n> > z**"
    await mount(doc)
    assert.equal(await get(".cm-line").nth(3).textContent(), "> wordnext")
    assert.equal(await get(".cm-line").nth(4).textContent(), "> > z**")
    assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["a", "> word"])
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await read(), doc)
  })

  await t.test("indented code recognizes only the first opener and leaves later lines literal", async () => {
    const doc = "    [[target]]\n    [[body]]\n\n    %%word%%\n\n    [^x] label\n    [^y] next"
    await mount(doc)
    assert.deepEqual(await get(".cm-line").allTextContents(),
      ["    target]]", "    [[body]]", "", "    %%word%%", "", "    [^x] label", "    [^y] next"])
    assert.equal(await get(".cm-lp-internal").count(), 0)
    await key.press("Alt+ArrowRight")
    assert.equal(await head(), 4)
    assert.equal(await get(".cm-line").first().textContent(), "    [[target]]")
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    await mode("live")
    assert.equal(await read(), doc)

    await mount("    %%word%%")
    assert.equal(await get(".cm-line").textContent(), "    word%%")
    await cursor(4)
    assert.equal(await get(".cm-line").textContent(), "    %%word%%")

    const url = "https://example.test/a"
    await mount("    " + url + " text\n    " + url)
    await cursor(10)
    const link = get(".cm-lp-code[data-lp-url]")
    assert.equal(await link.count(), 1)
    await link.click()
    assert.equal(await head(), 10)
    assert.deepEqual(await page.evaluate(() => events.splice(0)), [url])
    await mode("source")
    await link.click()
    assert.deepEqual(await page.evaluate(() => events.splice(0)), [])
    await link.click(modifier)
    assert.deepEqual(await page.evaluate(() => events.splice(0)), [url])

    await mount("x **a\n b** y")
    await cursor(7)
    assert.equal(await get(".cm-line").last().locator(".cm-lp-strong").first().textContent(), "b**")
    if (await page.evaluate(() => /Mac/.test(navigator.platform))) {
      await key.press("ArrowUp")
      assert.equal(await head(), 1)
    }
  })

  await t.test("fenced code colors, raw HTML and literal text in light and dark editors", async () => {
    const doc = "x\n\n```js\nconst answer = 42\nconsole.log('hello') // comment\n```\n\n<b class='test'>**literal**</b>"
    const colors = selectors => page.evaluate(selectors => selectors.map(selector =>
      getComputedStyle(view.contentDOM.querySelector(selector)).color.match(/\d+/g)
        .map(n => (+n).toString(16).padStart(2, "0")).join("")), selectors)
    for (const [appearance, expected] of [
      ["dark", ["fa99cd", "dadada", "fb464c", "a882ff", "53dfdd", "e0de71", "44cf6e", "666666", "b3b3b3"]],
      ["light", ["d53984", "222222", "e93147", "7852ee", "00bfbc", "e0ac00", "08b94e", "ababab", "5c5c5c"]],
    ]) {
      await mount(doc, { appearance })
      assert.deepEqual(await colors([".cm-lp-language button"]), expected.slice(-1))
      for (const state of ["live", "source"]) {
        await mode(state)
        await cursor(doc.indexOf("literal"))
        assert.deepEqual(await colors([".tok-keyword", ".tok-definition", ".tok-operator", ".tok-number",
          ".tok-variableName:not(.tok-definition)", ".tok-propertyName", ".tok-string", ".tok-comment"]), expected.slice(0, -1))
        assert.deepEqual(await colors([".cm-lp-html-tag", ".cm-lp-html-attribute", ".cm-lp-html-value", ".cm-lp-html-bracket"]),
          [expected[2], expected[5], expected[6], expected[8]])
        assert.equal(await get(".cm-lp-strong").count(), 0)
        assert.equal(await read(), doc)
      }
    }
  })

  await t.test("code info strings use the first language and leave a copy icon for anonymous blocks", async () => {
    const doc = "above\n\n```js {1,2}\nfirst\n```\n\n```\nsecond\n```\n\n```unknown:title\nthird\n```"
    await mount(doc)
    const buttons = get('[aria-label="Copy code"]')
    assert.deepEqual(await buttons.allTextContents(), ["JavaScript", "", "unknown"])
    assert.deepEqual(await buttons.first().evaluate(el => {
      const row = el.closest(".cm-line").getBoundingClientRect(), b = el.getBoundingClientRect()
      return [b.top - row.top, row.right - b.right, b.height]
    }), [6, 6, 26])
    assert.equal(await read(), doc)
  })

  await t.test("partial fences remain editable until a matching close, including after a task", async () => {
    const copy = get('[aria-label="Copy code"]')
    const open = "above\n\n  ```js\n  text\n```\n\n**still code**"
    await mount(open)
    assert.equal(await copy.count(), 0)
    assert.equal(await get(".cm-lp-fence").innerText(), "  ```js")
    assert.equal(await get(".cm-lp-strong").count(), 0)
    const close = open.lastIndexOf("```")
    await page.evaluate(from => view.dispatch({ changes: { from, insert: "  " } }), close)
    assert.equal(await copy.innerText(), "JavaScript")
    assert.equal(await get(".cm-lp-strong").innerText(), "still code")
    assert.ok(await run("undo"))
    assert.equal(await copy.count(), 0)
    assert.equal(await read(), open)

    for (const [prefix, close, shown] of [
      ["  ", "  ", "JavaScript"], ["- ", "", "- JavaScript"], ["1. ", "\t", "1. JavaScript"],
      ["- [ ] ", "    ", " JavaScript"], ["- parent\n  ", "  ", "  JavaScript"],
    ]) {
      const doc = "x\n\n" + prefix + "~~~js\n  text\n\n" + close + "~~~~  \n\ny"
      await mount(doc)
      assert.deepEqual(await get(".cm-lp-fence").allTextContents(), [shown, ""])
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
        value: { writeText: async text => events.push(text) } }))
      await copy.click()
      assert.equal(await page.evaluate(() => events.at(-1)), "  text")
      await page.evaluate(() => view.focus())
      await cursor(doc.indexOf("text"))
      await copy.waitFor({ state: "detached" })
      assert.equal((await get(".cm-lp-fence").allTextContents())[1], close + "~~~~  ")
      await cursor(0)
      assert.equal(await copy.innerText(), "JavaScript")
      await mode("source")
      assert.equal(await copy.count(), 0)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a code body reveals both fences, copying excludes Markdown", async () => {
    await mount(example)
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async text => events.push(text) } }))
    const copy = get('[aria-label="Copy code"]')
    assert.equal(await copy.innerText(), "JavaScript")
    const edges = () => get(".cm-lp-code-line").evaluateAll(els => els.map(el => {
      const style = getComputedStyle(el)
      return [el.offsetHeight, style.borderTopLeftRadius, style.borderBottomLeftRadius,
        style.borderTopRightRadius, style.borderBottomRightRadius]
    }))
    const corners = [[21,"4px","0px","4px","0px"], [21,"0px","0px","0px","0px"], [21,"0px","4px","0px","4px"]]
    assert.deepEqual(await edges(), corners)
    await copy.click()
    assert.equal(await page.evaluate(() => events.at(-1)), "const answer = 42")
    await page.evaluate(() => view.focus())
    await cursor(example.indexOf("answer"))
    await copy.waitFor({ state: "detached" })
    assert.deepEqual(await edges(), corners)
    assert.deepEqual(await get(".cm-lp-fence").allTextContents(), ["```js", "```"])
    await cursor(0)
    assert.equal(await copy.innerText(), "JavaScript")
    assert.equal(await read(), example)
  })

  await t.test("a viewBox-only SVG keeps its dimensions and vertical cursor targets while editing", async () => {
    const svg = "data:image/svg+xml;base64," + (await readFile(new URL("./fixtures/sample.svg", import.meta.url))).toString("base64")
    for (const raw of ["![[sample.svg]]", "![x](sample.svg)", "before ![[sample.svg|125]] after"]) {
      const doc = "previous\n" + raw + "\nnext line"
      await mount(doc, { svg })
      const image = get(".cm-lp-image img")
      await image.waitFor()
      const box = await image.boundingBox()
      const width = raw.includes("125") ? 125 : 300
      assert.deepEqual([box.width, box.height], [width, width / 2])
      const next = get(".cm-line").last()
      const before = (await next.boundingBox()).y
      if (width === 300) {
        await cursor(8)
        await key.press("Shift+ArrowDown")
        assert.equal(await selected(), "\n")
        await cursor(doc.length)
        await key.press("ArrowUp")
        assert.equal(await head(), 9)
      }
      await cursor(doc.indexOf("!"))
      await key.press("ArrowRight")
      await key.press("Enter")
      assert.equal(await selected(), "sample.svg")
      await get(".cm-lp-image-preview img").waitFor()
      const preview = await get(".cm-lp-image-preview img").boundingBox()
      assert.deepEqual([preview.width, preview.height], [box.width, box.height])
      assert.equal((await next.boundingBox()).y, before)
      await key.press("Escape")
      assert.equal(await get(".cm-lp-image-preview").count(), 0)
      assert.equal(await read(), doc)
    }
    await page.setViewportSize({ width: 240, height: 900 })
    try {
      await mount("x\n![[sample.svg]]", { svg })
      await get(".cm-lp-image img").waitFor()
      const box = await get(".cm-lp-image img").boundingBox()
      assert.ok(box.width > 100 && box.x + box.width <= 240)
      assert.equal(box.width, box.height * 2)
    } finally { await page.setViewportSize({ width: 720, height: 1500 }) }
  })

  await t.test("an unresolved image exposes editable Markdown instead of swallowing a character", async () => {
    for (const raw of ["![[missing.png]]", "![alt](missing.png)", "before ![[missing.png]] after"]) {
      const doc = "previous\n" + raw + "\nnext line"
      await mount(doc)
      const notice = get(".cm-lp-missing")
      assert.equal(await notice.innerText(), "“missing.png” could not be found.")
      assert.equal((await notice.boundingBox()).height, 37)
      await notice.click()
      await page.waitForFunction(() => !view.state.selection.main.empty)
      assert.equal(await selected(), raw.replace(/^before | after$/g, ""))
      const from = doc.indexOf("!")
      assert.equal(await head(), from)
      await cursor(from)
      await key.press("ArrowRight")
      assert.equal(await head(), from + 1)
      await key.press("Backspace")
      assert.equal(await read(), doc.replace("!", ""))
      assert.ok(await run("undo"))
      assert.equal(await read(), doc)
      await cursor(0)
      await notice.waitFor()
      if (from === 9) {
        await cursor(5)
        await key.press("Shift+ArrowDown")
        assert.equal(await head(), 14)
      }
      await mode("source")
      assert.equal(await get(".cm-lp-missing,.cm-lp-image").count(), 0)
      assert.equal(await read(), doc)
    }
    await mount("x\n![[pending.png]]", { slow: true })
    await mode("source")
    await page.evaluate(() => completeImage(undefined))
    assert.equal(await get(".cm-lp-missing").count(), 0)
    assert.equal(await read(), "x\n![[pending.png]]")
  })

  await t.test("image selection, zoom, path reveal and cleanup", async () => {
    for (const raw of ["![[sample.svg|240]]", "![sample.svg|240](sample.svg)"]) {
      const doc = "Start\n\n" + raw
      await mount(doc)
      const image = get(".cm-lp-image img")
      await image.click()
      assert.equal(await get(".cm-lp-image-selected").count(), 1)
      assert.equal(await head(), 7)
      await get('[aria-label="Zoom image"]').click()
      assert.equal(await get("dialog[open] div").textContent(), raw.startsWith("![[") ? "" : "sample.svg")
      assert.equal(await get("dialog[open]").getAttribute("aria-label"), "sample.svg")
      await key.press("Escape")
      await get("dialog").waitFor({ state: "detached" })
      await get('[aria-label="Edit image"]').click()
      assert.equal(await selected(), "sample.svg")
      assert.equal(await head(), doc.lastIndexOf("sample.svg") + 10)
      assert.equal(await get(".cm-lp-image").count(), 0)
      await key.press("Escape")
      assert.equal(await get(".cm-lp-image-selected").count(), 1)
      await get('[aria-label="Zoom image"]').click()
      await mode("source")
      assert.equal(await get("dialog,.cm-lp-image").count(), 0)
      assert.equal(await read(), doc)
    }
  })

  await t.test("image navigation, inline edits, clipboard, resizing, undo and read-only", async () => {
    const make = async (raw, options) => {
      const doc = "x\n\n" + raw + "\n\n::unrecognized::"
      await mount(doc, options)
      await get(".cm-lp-image img").waitFor()
      await cursor(3)
      await key.press("ArrowRight")
      assert.equal(await head(), 3)
      assert.equal(await get(".cm-lp-image-selected img").count(), 1)
      return doc
    }
    const clip = cut => page.evaluate(cut => {
      const clipboardData = new DataTransfer()
      view.contentDOM.dispatchEvent(new ClipboardEvent(cut ? "cut" : "copy", { clipboardData, bubbles: true, cancelable: true }))
      return clipboardData.getData("text/plain")
    }, cut)
    for (const raw of ["![[sample.svg|Caption|200x100]]", '![Caption|200x100](<sample.svg> "title")']) {
      const doc = await make(raw)
      await key.press("ArrowRight")
      assert.equal(await head(), 3 + raw.length)
      await key.press("ArrowLeft")
      assert.equal(await head(), 3 + raw.length)
      await key.press("Enter")
      assert.equal(await selected(), raw.startsWith("![[") ? "sample.svg" : '<sample.svg> "title"')
      assert.equal(await get(".cm-lp-image").count(), 0)
      const row = await get(".cm-line").nth(2).boundingBox()
      const gap = await get(".cm-lp-image-gap").boundingBox()
      assert.equal(row.height + gap.height, 100)
      assert.equal((await get(".cm-lp-image-preview img").boundingBox()).height, 100)
      await key.press("Enter")
      await key.press("Tab")
      assert.equal(await selected(), "Caption|200x100")
      await key.press("Escape")
      assert.equal(await head(), 3)
      assert.equal(await clip(false), raw)
      await key.press("=")
      assert.equal(await read(), doc.replace("200x100", "225"))
      await key.press("-")
      assert.equal(await read(), doc.replace("200x100", "200"))
      await key.press("0")
      assert.equal(await read(), doc.replace("|200x100", ""))
      await make(raw)
      await key.press("Shift+ArrowRight")
      assert.equal(await selected(), raw)
      assert.equal(await get(".cm-lp-image img").count(), 1)
      await key.press("ArrowRight")
      await key.press("Backspace")
      assert.equal(await read(), doc.replace(raw, ""))
      await run("undo")
      assert.equal(await read(), doc)
      await make(raw)
      assert.equal(await clip(true), raw)
      assert.equal(await read(), doc.replace(raw, ""))
      await make(raw, { readOnly: true })
      await key.press("=")
      await key.press("Backspace")
      assert.equal(await clip(true), raw)
      assert.equal(await read(), doc)
      assert.equal(await get(".cm-lp-image-grip").count(), 0)
    }
  })

  await t.test("small movements and Escape cancel resize, committed widths use the displayed ratio", async () => {
    const svg = "data:image/svg+xml;base64," + (await readFile(new URL("./fixtures/sample.svg", import.meta.url))).toString("base64")
    const doc = "x\n\n![[sample.svg|125]]"
    await mount(doc, { svg })
    const image = get(".cm-lp-image img")
    await image.waitFor()
    const { x, y, width, height } = await image.boundingBox()
    for (const [dx, dy, cancel, expected] of [[121, 57, false, 125], [180, 90, true, 125], [80, 70, false, 139]]) {
      await page.mouse.move(x + width - 5, y + height - 5)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 4 })
      assert.equal(await read(), doc)
      if (cancel) await key.press("Escape")
      await page.mouse.up()
      assert.equal(await read(), doc.replace("125", String(expected)))
      assert.equal((await image.boundingBox()).width, expected)
    }
    await run("undo")
    assert.equal(await read(), doc)
  })

  await t.test("the image viewer zooms at the pointer, clamps scrolling and restores the editor", async () => {
    const svg = "data:image/svg+xml;base64," + (await readFile(new URL("./fixtures/sample.svg", import.meta.url))).toString("base64")
    const doc = "x\n\n![[sample.svg|100]]\n\n![Other|160](sample.svg)"
    await mount(doc, { svg })
    await get(".cm-lp-image img").first().click({ position: { x: 8, y: 8 } })
    await key.press("Space")
    const picture = get("dialog img")
    await picture.waitFor()
    const transform = () => picture.evaluate(el => el.style.transform)
    assert.equal((await picture.boundingBox()).width, 720)
    await page.mouse.click(360,750)
    assert.match(await transform(), /scale\(1\)/)
    await page.mouse.dblclick(500,700)
    assert.equal(await transform(), "translate(-350px, 0px) scale(2.5)")
    const wheel = (deltaX, deltaY, ctrlKey = false) => picture.evaluate((img, args) =>
      img.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 440, clientY: 750, ...args })),
    { deltaX, deltaY, ctrlKey })
    assert.equal(await wheel(80,30), false)
    assert.equal(await transform(), "translate(-470px, 0px) scale(2.5)")
    await wheel(300,0)
    assert.equal(await transform(), "translate(-540px, 0px) scale(2.5)")
    await page.mouse.dblclick(430,750)
    assert.match(await transform(), /scale\(1\)/)
    await wheel(0,-150,true)
    assert.equal(await transform(), "translate(-80px, 0px) scale(2)")
    await key.press("ArrowRight")
    assert.equal(await get("dialog div").textContent(), "Other")
    assert.equal(await transform(), "translate(0px, 0px) scale(1)")
    for (let i = 0; i < 13; i++) await key.press("=")
    assert.match(await transform(), /scale\(10\)/)
    await key.press("-")
    assert.match(await transform(), /scale\(8\.3\)/)
    await key.press("Escape")
    await get("dialog").waitFor({ state: "detached" })
    assert.equal(await page.evaluate(() => view.hasFocus), true)
    assert.equal(await read(), doc)
  })

  await t.test("drag and reset image width and cycle a zoomed gallery without editing", async () => {
    const raw = "![One|180](one.svg)"
    const doc = "x\n\n" + raw + "\n\n![Two|150](two.svg)"
    await mount(doc)
    const images = get(".cm-lp-image img")
    const first = images.first()
    const { x, y, width, height } = await first.boundingBox()
    await page.mouse.move(x + width - 6, y + height - 6)
    await page.mouse.down()
    await page.mouse.move(x + 230, y + 216, { steps: 4 })
    assert.equal(await read(), doc)
    await page.mouse.up()
    assert.equal(await read(), doc.replace("180", "230"))
    await run("undo")
    assert.equal(await read(), doc)
    await get(".cm-lp-image-grip").first().dblclick()
    assert.equal(await read(), doc.replace("|180", ""))
    await run("undo")
    await first.click()
    await key.press("Space")
    const title = get("dialog[open] div")
    assert.equal(await title.textContent(), "One")
    await key.press("ArrowLeft")
    assert.equal(await title.textContent(), "Two")
    await key.press("=")
    assert.match(await get("dialog img").getAttribute("style"), /scale\(1.2\)/)
    await key.press("ArrowRight")
    assert.equal(await title.textContent(), "One")
    await key.press("Space")
    await get("dialog").waitFor({ state: "detached" })
    assert.equal(await read(), doc)
  })

  await t.test("picker edits only the color prefix and undo restores it", async () => {
    await mount("==old==")
    await cursor(3)
    assert.equal(await get(".cm-lp-swatch").count(), 0)
    await mount("==🔴old== and ==🔵blue==")
    await cursor(5)
    await get(".cm-lp-swatch").click()
    assert.deepEqual(await get(".cm-lp-picker-menu button").allTextContents(),
      ["Default", "Red", "Orange", "Yellow", "Green", "Blue", "Purple"])
    await get(".cm-lp-picker-menu [data-action=green]").click()
    assert.equal(await read(), "==🟢old== and ==🔵blue==")
    await cursor((await read()).indexOf("blue"))
    await get(".cm-lp-swatch").focus()
    await key.press("Enter")
    assert.equal(await get(".cm-lp-picker-menu [aria-checked=true]").textContent(), "Blue")
    await key.press("Enter")
    assert.equal(await read(), "==🟢old== and ==blue==")
    await run("undo")
    assert.equal(await read(), "==🟢old== and ==🔵blue==")
  })

  await t.test("a cell keeps focus in a top-layer picker and a plain highlight accepts a double-click", async () => {
    const doc = "x\n\n| A | B |\n|---|---|\n| first | ==🟢hi== |\n\ny"
    await mount(doc)
    await get("td").first().click()
    await key.press("Tab")
    await key.press("ArrowRight")
    await get(".cm-lp-swatch").click()
    await get(".cm-lp-picker-menu [data-action=blue]").click()
    assert.equal(await read(), doc.replace("🟢","🔵"))
    assert.equal(await get(".cm-lp-cell-editor .cm-content:focus").count(),1)
    await run("undo")
    assert.equal(await read(),doc)
    await mount(doc.replace("🟢",""))
    const mark = get("td mark")
    const rect = await mark.boundingBox()
    await page.mouse.dblclick(rect.x + 1, rect.y + rect.height/2)
    assert.deepEqual(await page.evaluate(()=>window.getSelection().toString()),"==")
    assert.equal(await get(".cm-lp-picker-menu").count(),0)
  })

  await t.test("a pointer-opened highlight picker routes palette keys without stealing the cell caret", async () => {
    const doc = "x\n\n| Header | More |\n|---|---|\n| ==🟢green== | normal |\n\ny"
    const cell = () => page.evaluate(() => cellState())
    const palette = get(".cm-lp-picker-menu")
    for (const [action, expected] of [
      ["Escape", ["==🟢green==", 7, 7]],
      ["ArrowDown", ["==green==", 5, 5]],
      ["ArrowUp", ["==🟣green==", 7, 7]],
      ["mouse", ["==🔵green==", 7, 7]],
      ["g", ["==🟢gregen==", 8, 8]],
    ]) {
      await mount(doc)
      const r = await get("td mark").boundingBox()
      await page.mouse.dblclick(r.x + r.width / 2, r.y + r.height / 2)
      assert.equal(await palette.count(), 1)
      assert.deepEqual(await cell(), ["==🟢green==", 7, 7])
      if (action === "mouse") await palette.locator("[data-action=blue]").click()
      else {
        await key.press(action)
        if (action.startsWith("Arrow")) await key.press("Enter")
      }
      assert.equal(await get(".cm-lp-cell-editor .cm-content:focus").count(), 1)
      assert.deepEqual(await cell(), expected, action)
      if (action === "g") await key.press("Escape")
      assert.equal(await palette.count(), 0)
    }
  })

  await t.test("drag a rendered link without moving a previous selection or opening it", async () => {
    for (const [label, insert, opts] of [
      ["[site](https://example.org)", "https://example.org/", {}],
      ["<https://example.org>", "https://example.org/", {}],
      ["[[File|Alias]]", "File", {}],
      ["[relative](File.md)", "File.md", {}],
      ["[[File#Heading#^block|Alias]]", "[[File]]", { drop: true }],
      ["[[File|Alias]]", "", { readOnly: true }],
      ["[site](https://example.org)", "", { readOnly: true }],
    ]) {
      const doc = "above\n\n" + label + "\n\nbelow"
      await mount(doc, opts)
      await page.evaluate(() => selectRanges([1, 4]))
      const source = await get("[draggable=true][data-lp-target],[draggable=true][data-lp-url]").boundingBox()
      const target = await page.evaluate(() => view.coordsAtPos(view.state.doc.length - 3))
      await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
      await page.mouse.down()
      await page.mouse.move(target.left, (target.top + target.bottom) / 2, { steps: 6 })
      // Chrome may start the native drag on the last move. Give the
      // destination a dragover before releasing, as in the cell tests.
      await page.mouse.move(target.left, (target.top + target.bottom) / 2)
      await page.mouse.up()
      assert.equal(await read(), doc.slice(0, -3) + insert + "low", label)
      assert.deepEqual(await page.evaluate(() => events), opts.drop
        ? [[{path: "File", headings: ["Heading"], block: "block"}, true]] : [])
      if (opts.readOnly) continue
      assert.equal(await selected(), insert.startsWith("https") ? insert : "")
      assert.equal(await head(), doc.length - 3 + insert.length)
      await run("undo")
      assert.equal(await read(), doc)
    }
  })

  await t.test("dragging a rendered cell link copies its target into a cell or the note, in one undo", async () => {
    const dragLink = async (target, opts = {}) => {
      const link = get("td [draggable=true]").first()
      const box = await link.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(target.x, target.y, { steps: 10 })
      await page.mouse.move(target.x, target.y)
      if (opts.cancel) await key.press("Escape")
      await page.mouse.up()
    }
    for (const [label, insert, opts] of [
      ["[[Compare\\|Link]]", "Compare", {}],
      ["[[Folder/Note#Area\\|Link]]", "[[Folder/Note]]", { drop: true }],
      ["[Link](https://a.com)", "[Link](https://a.com/)", {}],
    ]) {
      const doc = "intro\n\n| Name | Qty | Ref |\n| :--- | ---: | :---: |\n| **B** | 2 | " + label + " |\n| A | 10 | |\n\nend"
      for (const [index, before, after] of [[0, "Na", "me"], [3, "**B", "**"], [4, "", "2"], [8, "", ""], [-1, "e", "nd"]]) {
        await mount(doc, opts)
        if (index >= 0) {
          const r = await get("th, td").nth(index).boundingBox()
          await dragLink({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
          const at = before.length + insert.length
          assert.deepEqual(await page.evaluate(() => cellState()), [before + insert + after, at, at])
          assert.equal(await get("td[aria-selected], th[aria-selected]").count(), 0)
          assert.ok((await read()).includes(label))
        } else {
          const r = await page.evaluate(() => view.coordsAtPos(view.state.doc.length - 2))
          await dragLink({ x: r.left, y: (r.top + r.bottom) / 2 })
          assert.equal(await read(), doc.slice(0, -2) + insert + after)
          assert.equal(await head(), doc.length - 2 + insert.length)
        }
        assert.deepEqual(await page.evaluate(() => events), opts.drop ? [[{path:"Folder/Note",headings:["Area"],block:undefined}, true]] : [])
        await run("undo")
        assert.equal(await read(), doc)
      }
      await mount(doc, opts)
      const r = await get("th").first().boundingBox()
      await dragLink({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, { cancel: true })
      assert.equal(await read(), doc)
      assert.deepEqual(await page.evaluate(() => events), [])
    }
  })

  await t.test("empty and repeated wiki aliases do not turn a caret into a text selection", async () => {
    for (const raw of ["[[Note|]]", "[[|]]", "[[Note||]]"]) {
      const doc = "x\n\n" + raw + "\n\ny"
      await mount(doc)
      await key.press("ArrowDown")
      await key.press("ArrowDown")
      assert.equal(await head(), 3 + raw.length)
      assert.equal(await selected(), "")
      assert.equal(await read(), doc)
    }
    await mount("x\n\n[[Title|a|b]] [[#]] [[Title|#name]] [[|alias]]")
    assert.deepEqual(await get(".cm-lp-internal").allTextContents(), ["ab", "#", "name", "alias"])
  })

  await t.test("internal targets, title chains, hover cancellation and completions", async () => {
    const doc = "Start\n\n# Parent\n\n## Child\n\nline ^x\n\n[[#Parent#Child|head]] [[#^x]] [alias](My%20Note.md#^id)"
    await mount(doc)
    const links = get(".cm-lp-internal")
    assert.deepEqual(await links.allTextContents(), ["head", "^x", "alias"])
    await links.last().click()
    assert.equal(await head(), 0)
    assert.deepEqual(await page.evaluate(() => events.splice(0)), [{ path: "My Note.md", headings: [], block: "id" }])
    await links.first().click(modifier)
    assert.equal(await head(), doc.indexOf("## Child"))
    await links.nth(1).click(modifier)
    assert.equal(await head(), doc.indexOf("^x"))
    await links.last().click(modifier)
    assert.deepEqual(await page.evaluate(() => events[0]), { path: "My Note.md", headings: [], block: "id" })
    await links.last().hover(modifier)
    await page.waitForFunction(() => document.querySelector(".cm-lp-preview")?.textContent.includes("My Note.md"))
    await page.mouse.move(1,1)
    await page.waitForFunction(() => events.includes("cancelled"))
    for (const format of ["wiki","markdown"]) {
      await mount("", { format })
      await key.type("[[My")
      await get(".cm-tooltip-autocomplete li").first().click()
      assert.equal(await read(), format === "wiki" ? "[[My Note#Title|Alias]]" : "[Alias](My%20Note#Title)")
    }
  })

  await t.test("hover previews support either modifier order, crossing the gap and switching modes", async () => {
    const doc = "Top\n\n[[Compare|hello]] and [label](Local.md)\n\nx [^id]\n\n[^id]: one\n    two"
    await mount(doc)
    const link = get('[data-lp-target="Compare"]')
    const card = get(".cm-lp-preview")
    await link.hover()
    await page.waitForTimeout(360)
    assert.equal(await card.count(), 0)
    await key.down("ControlOrMeta")
    await card.waitFor()
    await key.up("ControlOrMeta")
    assert.equal(await card.textContent(), "Preview of Compare")
    const box = await card.boundingBox(), label = await link.boundingBox()
    assert.ok(Math.abs(box.x - label.x) < 1)
    assert.ok(Math.abs(box.y - label.y - label.height - 10) < 1)
    await card.hover()
    await page.waitForTimeout(340)
    assert.equal(await card.count(), 1)
    await mode("source")
    await card.waitFor({ state: "detached" })
    await get('[data-lp-preview="Compare"]').first().hover(modifier)
    await card.waitFor()
    await page.mouse.move(1,1)
    await card.waitFor({ state: "detached" })
    await get('[data-lp-note="id"]').first().hover(modifier)
    await card.waitFor()
    assert.equal(await card.textContent(), "one\ntwo")
    await key.press("Escape")
    await card.waitFor({ state: "detached" })
    assert.equal(await read(), doc)
    assert.equal(await head(), 0)
  })

  await t.test("hover cancels stale providers and supports plain hover and host elements in static cells", async () => {
    await mount("x\n\n[[Slow]] and [[Ready]]", { slow: true, previewRequiresModifier: false })
    const card = get(".cm-lp-preview")
    await get('[data-lp-target="Slow"]').hover()
    await page.waitForFunction(() => events.includes("pending"))
    await get('[data-lp-target="Ready"]').hover()
    await page.waitForFunction(() => events.includes("cancelled"))
    await card.waitFor()
    await page.evaluate(() => resolveSlow("Old content"))
    assert.deepEqual(await card.allTextContents(), ["Preview of Ready"])
    await mount("top\n\n| A | B |\n| --- | --- |\n| [[Compare\\|cell]] | keep |", { element: true })
    await get(".cm-lp-table [data-lp-target]").hover(modifier)
    await card.waitFor()
    assert.equal(await card.locator("b").textContent(), "Compare")
    assert.equal(await get(".cm-lp-cell-editor").count(), 0)
    assert.equal(await head(), 0)
  })

  await t.test("Tab keeps a wiki target open and Enter commits a heading without an alias", async () => {
    await mount("")
    await key.type("[[co")
    const option = get(".cm-tooltip-autocomplete li").first()
    await option.waitFor()
    assert.equal(await get("li.cm-lp-choice").count(), 1)
    await key.press("Tab")
    assert.equal(await read(), "[[Compare]]")
    assert.equal(await head(), 9)
    await key.type("#")
    await get(".cm-completionDetail").waitFor()
    assert.equal(await get(".cm-completionLabel").innerText(), "Heading **bold**")
    await key.press("Enter")
    assert.equal(await read(), "[[Compare#Heading **bold**]]")
    assert.equal(await head(), (await read()).length)
  })

  await t.test("bare link prompts, trigger characters, aliases and navigation retain exact offsets", async () => {
    const option = get(".cm-lp-choice")
    const active = get(".cm-lp-choice[aria-selected=true]")
    await mount("")
    await key.type("[[")
    await option.first().waitFor()
    assert.equal(await active.count(), 0)
    await key.press("Enter")
    await key.press("Tab")
    assert.equal(await read(), "[[]]")
    assert.equal(await head(), 2)
    await key.type("m")
    await option.nth(1).waitFor()
    await option.nth(1).hover()
    assert.equal(await active.locator(".cm-completionLabel").innerText(), "More")
    await key.press("Tab")
    assert.equal(await read(), "[[Nested/More|More]]")
    assert.equal(await selected(), "More")
    await key.type("Alias")
    await active.waitFor()
    await key.press("Enter")
    assert.equal(await read(), "[[Nested/More|Alias]]")
    await mount("")
    await key.type("[[m")
    await active.waitFor()
    await key.press("Backspace")
    await get(".cm-lp-choice:not([aria-selected])").first().waitFor()
    await key.press("ArrowDown")
    await key.press("^")
    await get(".cm-lp-choice .cm-completionDetail").waitFor()
    assert.equal(await read(), "[[Compare^]]")
    await key.press("Enter")
    assert.equal(await read(), "[[Compare#^foo]]")
    assert.ok(await run("undo"))
    assert.equal(await read(), "[[Compare^]]")
    await mount("")
    await key.type("[[co")
    await active.waitFor()
    await key.press("#")
    await get(".cm-completionDetail").waitFor()
    await key.press("Enter")
    assert.equal(await read(), "[[Compare#Heading **bold**]]")
    await mount("")
    await key.type("[[co")
    await active.waitFor()
    await key.press("Shift+Enter")
    assert.equal(await read(), "[[co]]")
    assert.equal(await head(), 6)
    await mount("")
    await key.type("[[none")
    await active.getByText("No match found").waitFor()
    await key.press("Enter")
    assert.equal(await read(), "[[none]]")
    assert.equal(await head(), 8)
  })

  await t.test("completion edits only the active link and retains any existing alias", async () => {
    await mount("[[Old|label]] and [[Keep]]")
    await cursor(2)
    await key.type("c")
    await get(".cm-lp-choice").first().waitFor()
    await key.press("Enter")
    assert.equal(await read(), "[[Compare|label]] and [[Keep]]")
    assert.equal(await head(), 17)
    assert.ok(await run("undo"))
    assert.equal(await read(), "[[cOld|label]] and [[Keep]]")
    await mount("", { format: "markdown" })
    await key.type("[[co")
    await get(".cm-lp-choice").first().waitFor()
    await key.press("^")
    await get(".cm-completionDetail").waitFor()
    await key.press("Tab")
    assert.equal(await read(), "[](Compare#^foo)")
    assert.equal(await head(), 1)
  })

  await t.test("host tag suggestions continue a path with Tab and accept with a space", async () => {
    const active = get(".cm-lp-tag-choice[aria-selected=true]")
    await mount("", { tags: true })
    await key.type("#fol")
    await active.waitFor()
    await key.press("Tab")
    assert.equal(await read(), "#folder/")
    await active.waitFor()
    await key.press("Tab")
    assert.equal(await read(), "#folder/sub")
    await active.waitFor()
    await key.press("Enter")
    assert.equal(await read(), "#folder/sub ")
    await mount("", { tags: true })
    await key.type("#fo")
    await active.waitFor()
    await key.press("Control+n")
    await key.press("Enter")
    assert.equal(await read(), "#foobar ")
    assert.ok(await run("undo"))
    assert.equal(await read(), "")
  })

  await t.test("nested callout toggles are independent and insertion is undoable", async () => {
    await mount(example)
    const title = get("button.cm-lp-callout-icon")
    const visible = () => get(".cm-lp-callout-box > .cm-line").allTextContents()
    assert.ok(!(await visible()).includes("Hidden content"))
    await get(".cm-lp-callout-title").nth(1).click()
    assert.equal(await head(), 0)
    assert.ok((await visible()).includes("Hidden content"))
    await title.first().click()
    assert.equal(await title.count(), 1)
    await title.first().click()
    assert.ok((await visible()).includes("Hidden content"))
    assert.equal(await read(), example)
    await get(".cm-lp-callout-edit").first().click()
    assert.equal(await selected(), example.slice(example.indexOf("> [!tip]"), example.indexOf("\n\n> [!info]")))
    assert.equal(await title.count(), 0)
    await cursor(example.indexOf("nested example"))
    assert.equal(await title.count(), 0)
    await cursor(0)
    assert.ok((await visible()).includes("Hidden content"))
    await mount("one\ntwo")
    await key.press("ControlOrMeta+a")
    await run("insertCallout")
    assert.equal(await read(), "> [!NOTE]\n> one\n> two")
    assert.equal(await selected(), "NOTE")
    await run("undo")
    assert.equal(await read(), "one\ntwo")
  })

  await t.test("inline HTML stays literal inside the element, sanitized in preview and exact in Source", async () => {
    const raw = "<b onclick='oops()'>**literal** <em>nested</em></b>"
    const doc = "x\n\nBefore " + raw + " and <kbd>K</kbd> <br> <a href='https://invalid.test'>test</a> <i>unfinished"
    await mount(doc)
    const spans = get(".cm-lp-html-inline")
    assert.equal(await spans.count(), 4)
    assert.equal(await spans.first().textContent(), "**literal** nested")
    assert.equal(await spans.locator("b em").textContent(), "nested")
    assert.equal(await spans.locator("[onclick], [href], script, img").count(), 0)
    await spans.first().click()
    await get(".cm-lp-html-source").waitFor()
    assert.equal(await head(), doc.indexOf(raw))
    assert.equal(await selected(), raw)
    await cursor(doc.indexOf("literal"))
    assert.equal(await spans.count(), 3)
    assert.equal(await get(".cm-lp-html-source").textContent(), raw)
    assert.equal(await get(".cm-lp-strong").count(), 0)
    await mode("source")
    assert.equal(await spans.count(), 0)
    assert.equal(await read(), doc)
    await mode("live")
    await cursor(0)
    assert.equal(await spans.count(), 4)
    assert.equal(await read(), doc)
  })

  await t.test("HTML and its comments split the surrounding style and reveal each boundary independently", async () => {
    const doc = "x\n\n**left <em>**literal**</em> right**\n\n==one <!-- test --> two==\n\n**a <i>unfinished**"
    await mount(doc, {appearance:"dark"})
    assert.equal(await get(".cm-lp-html-inline em").textContent(), "**literal**")
    assert.equal(await get(".cm-lp-html-inline em").evaluate(el => getComputedStyle(el).fontWeight), "400")
    assert.deepEqual(await get(".cm-lp-highlight").allTextContents(), ["one ", " two"])
    const raw = get(".cm-lp-html-raw")
    assert.equal(await raw.textContent(), "<i>unfinished**")
    assert.equal(await raw.evaluate(el => getComputedStyle(el).fontWeight), "400")
    const row = get(".cm-line").filter({hasText:"<!-- test -->"})
    await cursor(doc.indexOf("one"))
    assert.equal(await row.textContent(), "==one <!-- test --> two")
    await cursor(doc.indexOf("test"))
    assert.equal(await row.textContent(), "one <!-- test --> two")
    await cursor(doc.indexOf("two"))
    assert.equal(await row.textContent(), "one <!-- test --> two==")
    await mode("source")
    assert.equal(await get(".cm-lp-html-inline").count(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("drags across inline HTML keep the original anchor and the complete source", async () => {
    const tag = "<em>hello world</em>", doc = "above\n\na " + tag + " end\n\nbelow"
    const from = doc.indexOf(tag), to = from + tag.length
    for (const [a, b] of [[from, to], [to, from], [to, 2], [from, doc.length - 2]]) {
      await mount(doc)
      const box = await get(".cm-lp-html-inline em").boundingBox()
      const point = async pos => {
        if (pos === from || pos === to)
          return [box.x + (pos === from ? .75 : box.width - .75), box.y + box.height / 2]
        const target = await page.evaluate(pos => view.coordsAtPos(pos), pos)
        return [target.left, (target.top + target.bottom) / 2]
      }
      await page.mouse.move(...await point(a))
      await page.mouse.down()
      await page.mouse.move(...await point(b), { steps: 6 })
      assert.equal(await get(".cm-lp-html-inline").count(), 1)
      await page.mouse.up()
      await get(".cm-lp-html-source").waitFor()
      await page.waitForTimeout(170)
      assert.deepEqual(await page.evaluate(() => [view.state.selection.main.anchor, view.state.selection.main.head]), [a,b])
      assert.equal(await read(), doc)
    }
  })

  await t.test("an edge click selects the entire inline HTML fragment, unless typing starts first", async () => {
    const doc = "x\n\na <em>hi</em> end"
    const tag = get(".cm-lp-html-inline em")
    for (const x of [1, 5, 11]) {
      await mount(doc)
      await tag.click({ position: { x, y: 7 } })
      await page.waitForFunction(() => !view.state.selection.main.empty)
      assert.deepEqual(await page.evaluate(() => [view.state.selection.main.anchor, view.state.selection.main.head]), [16, 5])
      assert.equal(await selected(), "<em>hi</em>")
      assert.equal(await read(), doc)
    }
    await mount(doc)
    await tag.click({ position: { x: 1, y: 7 } })
    await key.press("ArrowRight")
    await page.waitForTimeout(200)
    assert.equal(await selected(), "")
    assert.equal(await read(), doc)
  })

  // Exercise native CM handlers with an isolated transfer. No test reads
  // or replaces the operating system clipboard.
  const transfer = (type, input = {}) => page.evaluate(([type, input]) => {
    const data = new DataTransfer()
    for (const [mime, value] of Object.entries(input)) data.setData(mime, value)
    const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: data })
    document.activeElement.dispatchEvent(event)
    return Object.fromEntries(data.types.map(mime => [mime, data.getData(mime)]))
  }, [type, input])

  await t.test("rich copy keeps Markdown exact and renders only the selected source into portable HTML", async () => {
    const doc = "# **Title**\n\nPara _one_ with ==🟢green== and [[Note#Top|Alias]], ~~old~~, https://example.com and #topic.\n\n- [x] **done**\n- [ ] todo\n\n~~~js\nconst a = 1 < 3\n~~~\n\n> [!note]+ Read me\n> first\n> second\n\n| A | B |\n|---|---:|\n| **bold** | [[Note\\|Text]] |\n\n<details open onclick='bad()'><summary>Test</summary>Body<script>bad()</script></details>\n\nA ^[hello] and [^n]\n\n[^n]: **world**\n\n[Alias][id]\n\n[id]: https://example.org"
    for (const source of [false, true]) {
      await mount("outside\n\n" + doc + "\n\noutside")
      if (source) await mode("source")
      await page.evaluate(end => selectRanges([end, 9]), 9 + doc.length)
      const data = await transfer("copy")
      assert.equal(data["text/plain"], doc)
      assert.equal(data["text/markdown"], doc)
      const html = data["text/html"]
      assert.match(html, /<h1 [^>]+><strong>Title<\/strong><\/h1>/)
      assert.match(html, /<em>one<\/em> with <mark data-highlight="green">green<\/mark>/)
      assert.match(html, /<a href="Note#Top">Alias<\/a>, <del>old<\/del>/)
      assert.match(html, /<a href="#topic">#topic<\/a>/)
      assert.match(html, /<input type="checkbox" checked=""><strong>done<\/strong>/)
      assert.match(html, /<code class="language-js">const a = 1 &lt; 3\n<\/code>/)
      assert.match(html, /data-callout="note".*<p>first<br>\nsecond<\/p>/)
      assert.match(html, /<table>.*<td align="right"><a href="Note">Text<\/a><\/td>/)
      assert.match(html, /<details open=""><summary>Test<\/summary>Body<\/details>/)
      assert.match(html, /<sup><a href="#fn-2">\[2\]<\/a><\/sup>/)
      assert.match(html, /<li id="fn-2"><strong>world<\/strong><\/li>/)
      assert.match(html, /<a href="https:\/\/example.org">Alias<\/a>/)
      assert.doesNotMatch(html, /outside|onclick|<script|bad\(\)|contenteditable|cm-lp-|data-lp-/)
      assert.equal(await selected(), doc)
      assert.equal(await head(), 9)
      assert.equal(await run("undo"), false)
    }
  })

  await t.test("clipboard output filters, read-only cuts and unknown syntax survive the HTML fallback", async () => {
    const doc = "**secret** %%comment%% ~~~? [[custom|x]] <unknown>\n\n[bad](javascript:test) " +
      "[[data:test|bad]] [[//example.org|no]] ![alt](https://example.net/x.png) &lt;script&gt;"
    await mount(doc, {filterCopy: true, readOnly: true})
    await page.evaluate(end => selectRanges([0,end]), doc.length)
    const data = await transfer("cut")
    assert.equal(await read(), doc)
    const copy = doc.replace("secret","public")
    assert.equal(data["text/plain"], copy)
    assert.equal(data["text/markdown"], copy)
    assert.match(data["text/html"], /<strong>public<\/strong>/)
    assert.doesNotMatch(data["text/html"], /secret|javascript:|href="(?:data:|\/\/)|<img|<script|<unknown>/)
    for (const marker of ["pickaxe-md markdown", "obsidian"]) {
      await mount("ab")
      await cursor(1)
      await transfer("paste", { "text/plain": copy, "text/html": data["text/html"].replace("pickaxe-md markdown", marker) })
      assert.equal(await read(), "a" + copy + "b")
      assert.equal(await head(), copy.length + 1)
      assert.ok(await run("undo"))
      assert.equal(await read(), "ab")
    }
    await mount("word")
    await page.evaluate(() => selectRanges([4,0]))
    await transfer("paste", {"text/plain":"plain", "text/markdown":"https://example.org"})
    assert.equal(await read(), "[word](https://example.org)")
    assert.equal(await head(), 0)
  })

  await t.test("rich cut has one undo and rich paste preserves line-wise and multi-cursor distribution", async () => {
    await mount("abc\ndef")
    await cursor(1)
    const line = await transfer("copy")
    assert.equal(line["text/plain"], "abc")
    await cursor(6)
    await transfer("paste", line)
    assert.equal(await read(), "abc\nabc\ndef")
    assert.equal(await head(), 10)
    assert.ok(await run("undo"))
    await page.evaluate(() => selectRanges([0,2],[6,4]))
    const cut = await transfer("cut")
    assert.equal(cut["text/markdown"], "ab\nde")
    assert.match(cut["text/html"], /<p>ab<br>\nde<\/p>/)
    assert.equal(await read(), "c\nf")
    assert.ok(await run("undo"))
    assert.equal(await read(), "abc\ndef")
    await page.evaluate(() => selectRanges([1],[5]))
    await transfer("paste", cut)
    assert.equal(await read(), "aabbc\nddeef")
    assert.deepEqual(await page.evaluate(() => disclosure()[0]), [[3,3],[9,9]])
  })

  await t.test("a cell copies its decoded text independently of table and document selection", async () => {
    const doc = "above\n\n| A | B |\n| --- | --- |\n| **bold**<br>one\\|two | other |\n\nbelow"
    await mount(doc)
    await get(".cm-lp-table td").first().click()
    await key.press("ControlOrMeta+a")
    const data = await transfer("copy")
    assert.equal(data["text/markdown"], "**bold**\none|two")
    assert.match(data["text/html"], /<p><strong>bold<\/strong><br>\none\|two<\/p>/)
    assert.equal(data["obsidian/table"], undefined)
    assert.equal(await read(), doc)
  })

  await t.test("paste preserves selected link direction, per-cursor URLs and the destination list prefix", async () => {
    const paste = (text, html = "") => page.evaluate(([text, html]) => {
      const transfer = new DataTransfer()
      transfer.setData("text/plain", text)
      if (html) transfer.setData("text/html", html)
      view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }))
      return view.state.selection.ranges.map(r => [r.anchor, r.head])
    }, [text, html])
    await mount("one two")
    await page.evaluate(() => selectRanges([3,0], [4,7]))
    assert.deepEqual(await paste("https://a.com\nhttps://b.com"), [[20,0], [21,41]])
    assert.equal(await read(), "[one](https://a.com) [two](https://b.com)")
    assert.ok(await run("undo"))
    assert.equal(await read(), "one two")
    for (const [prefix, plain, html, expected] of [
      ["- ", "- one\n- two", "", "- one\n- two"],
      ["2. [ ] ", "- [x] Done", "", "2. [x] Done"],
      ["- ", "x", "<ul><li>one</li><li>two</li></ul>", "- one\n- two"],
      ["", "x", "<ul><li><input type='checkbox' checked>Done</li></ul>", "- [x] Done"],
      ["", "x", "<ol start='3'><li>one<ul><li>X</li></ul></li></ol>", "3. one\n    - X"],
      ["", "x", "<mark>ok</mark>", "==ok=="],
      ["", "x", "<pre><code class='language-js'>a = b\n</code></pre>", "```js\na = b\n```"],
      ["", "x", "<table><tr><th>Name</th><th align='right'>Qty</th></tr><tr><td><b>a|b</b></td><td>3</td></tr></table>",
        "|Name|Qty|\n|---|--:|\n|**a\\|b**|3|"],
      ["", "x", "<table><tr><td>a</td><td>b</td></tr></table>", "|   |   |\n|---|---|\n|a|b|"],
    ]) {
      await mount(prefix)
      await cursor(prefix.length)
      await paste(plain, html)
      assert.equal(await read(), expected)
      assert.ok(await run("undo"))
      assert.equal(await read(), prefix)
    }
    await mount("label")
    await page.evaluate(() => selectRanges([0,5]))
    await paste("https://example.net", "<strong>rich</strong>")
    assert.equal(await read(), "**rich**")
    await mount("label")
    await page.evaluate(() => selectRanges([0,5]))
    await paste("javascript:alert(0)")
    assert.equal(await read(), "javascript:alert(0)")
  })

  await t.test("sanitized HTML, rich paste and drop, plain paste and read-only", async () => {
    const doc = "x\n\n<div onclick='bad()'><strong>Hello</strong><script>bad()</script><img src=x onerror='bad()'></div>"
    await mount(doc)
    assert.equal(await get(".cm-lp-html").textContent(), "Hello")
    assert.equal(await get(".cm-lp-html :is(script,img,[onclick])").count(), 0)
    await get(".cm-lp-html").click()
    await get(".cm-lp-html").waitFor({ state: "detached" })
    assert.equal(await head(), 3)
    assert.equal(await selected(), doc.slice(3))
    await mode("source")
    assert.equal(await read(), doc)
    const paste = (type, rich = true) => page.evaluate(([type, rich]) => {
      const transfer = new DataTransfer()
      transfer.setData("text/plain", "plain")
      if (rich) transfer.setData("text/html", typeof rich === "string" ? rich : "<strong>bold</strong><script>bad()</script>")
      const coords = view.coordsAtPos(0)
      const opts = { bubbles: true, cancelable: true, clipboardData: transfer, dataTransfer: transfer,
        clientX: coords.left, clientY: coords.top + 2 }
      view.contentDOM.dispatchEvent(type === "paste" ? new ClipboardEvent(type, opts) : new DragEvent(type, opts))
    }, [type, rich])
    for (const type of ["paste","drop"]) {
      await mount("")
      await paste(type)
      assert.equal(await read(), "**bold**", type)
    }
    await mount("")
    await paste("paste", '<p><strong>Bold</strong> <em>italics</em> <a href="https://example.org">Link</a></p><ul><li>one</li><li>two</li></ul>')
    assert.equal(await read(), "**Bold** _italics_ [Link](https://example.org)\n\n- one\n- two")
    await mount("")
    await paste("paste", false)
    assert.equal(await read(), "plain")
    await mount(example, {readOnly: true})
    await paste("paste")
    assert.equal(await read(), example)
    assert.equal(await get(".cm-lp-table select,.cm-lp-cell-editor,.cm-lp-swatch").count(), 0)
    assert.equal(await run("insertTable"), false)
  })

  await t.test("a rendered table link delegates to the parent before entering a cell", async () => {
    const doc = "x\n\n| A | B |\n| --- | --- |\n| [[My Note#Title\\|Link]] | [Relative](Other%20Note.md) |"
    await mount(doc)
    const labels = get(".cm-lp-table .cm-lp-internal")
    assert.deepEqual(await labels.allTextContents(), ["Link", "Relative"])
    await labels.first().click()
    await labels.last().click({ button: "middle" })
    assert.deepEqual(await page.evaluate(() => events), [
      { path: "My Note", headings: ["Title"], block: undefined }, { path: "Other Note.md", headings: [], block: undefined },
    ])
    assert.equal(await get(".cm-lp-cell-editor").count(), 0)
    await get(".cm-lp-table td").first().click({ position: { x: 2, y: 3 } })
    assert.equal((await page.evaluate(() => cellState()))[0], "[[My Note#Title|Link]]")
    assert.equal(await read(), doc)
  })

  await t.test("images in a table share the parent resolver, key bindings, escaping and history", async () => {
    const doc = "x\n\n| A | B |\n| --- | --- |\n| ![Alt\\|80x40](pic.png) | Test |\n| ![[icon.png\\|90]] | More |"
    await mount(doc)
    const pictures = get(".cm-lp-table .cm-lp-cell-image[src]")
    assert.deepEqual(await pictures.evaluateAll(els => els.map(el => [el.alt, el.width, el.getAttribute("height")])),
      [["Alt",80,"40"], ["icon.png",90,null]])
    await pictures.first().click()
    const active = () => page.evaluate(() => cellState())
    const original = "![Alt|80x40](pic.png)"
    assert.deepEqual(await active(), [original,0,0])
    assert.ok(await page.evaluate(() => events.includes("aborted")))
    await key.press("ArrowRight")
    assert.equal(await get("td .cm-lp-image-selected").count(), 1)
    await key.press("Enter")
    assert.deepEqual(await active(), [original,13,20])
    await key.press("Escape")
    await key.press("Tab")
    assert.deepEqual(await active(), [original,2,11])
    await key.press("Escape")
    for (const [k, label] of [["=","Alt\\|100"], ["-","Alt\\|75"], ["0","Alt"]]) {
      await key.press(k)
      assert.equal(await read(), doc.replace("Alt\\|80x40", label))
    }
    await key.press("ControlOrMeta+z")
    assert.equal(await read(), doc.replace("80x40", "75"))
    await mount(doc)
    await pictures.last().click({ position: { x: 8, y: 8 } })
    await key.press("ArrowRight")
    await key.press("Enter")
    assert.deepEqual(await active(), ["![[icon.png|90]]",3,11])
    await key.press("Escape")
    await key.press("0")
    assert.equal(await read(), doc.replace("\\|90", ""))
    await mode("source")
    assert.equal(await pictures.count(), 0)
    assert.equal(await get(".cm-lp-cell-editor").count(), 0)
    await mount(doc, {readOnly: true})
    await pictures.first().waitFor()
    await pictures.first().click()
    assert.equal(await get(".cm-lp-cell-editor").count(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("completing a wiki link inside a cell and navigating to the parent document", async () => {
    const doc = "Top\n\n| A | B |\n| --- | --- |\n|   | [[#Target]] |\n\n# Target"
    await mount(doc)
    await get(".cm-lp-table td").first().click()
    await key.type("[[My")
    const choice = get(".cm-lp-choice")
    await choice.waitFor()
    await key.press("Tab")
    assert.deepEqual(await page.evaluate(() => cellState()), ["[[My Note#Title|Alias]]",16,21])
    await choice.waitFor({ state: "detached" })
    assert.equal(await read(), doc.replace("|   |", "| [[My Note#Title\\|Alias]] |"))
    await key.press("Tab")
    await get(".cm-lp-cell-editor .cm-lp-internal").click(modifier)
    assert.equal(await head(), (await read()).lastIndexOf("# Target"))
    assert.ok(await page.evaluate(() => view.hasFocus))
    await mount(doc)
    await get(".cm-lp-table td").first().click()
    await key.type("[[co")
    await choice.waitFor()
    await key.press("Shift+Enter")
    assert.deepEqual(await page.evaluate(() => cellState()), ["[[co]]",6,6])
    assert.equal(await read(), doc.replace("|   |", "| [[co]] |"))
  })

  await t.test("paste in a cell keeps ordinary text, URLs, converted HTML and structured rectangles distinct", async () => {
    const doc = "x\n\n| A | B |\n| --- | --- |\n| 2 | keep |\n| 3 | stay |"
    const paste = data => page.evaluate(data => {
      const transfer = new DataTransfer()
      for (const [mime, value] of Object.entries(data)) transfer.setData(mime, value)
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }))
    }, data)
    for (const [data, value] of [
      [{ "text/plain": "a\tb\nc\td" }, "a\tb\nc\td"],
      [{ "text/plain": "https://example.org" }, "[2](https://example.org)"],
      [{ "text/plain": "fallback", "text/html": "<b>Rich</b>" }, "**Rich**"],
      [{ "text/plain": "fallback", "text/html": "<table><tr><th>One</th><th>B</th></tr><tr><td><strong>red</strong></td><td>12</td></tr></table>" },
        "|One|B|\n|---|---|\n|**red**|12|"],
    ]) {
      await mount(doc)
      await get("td").first().click()
      await key.press("ControlOrMeta+a")
      await paste(data)
      assert.equal((await page.evaluate(() => cellState()))[0], value)
      assert.ok((await read()).endsWith("| keep |\n| 3 | stay |"))
      await run("undo")
      assert.equal(await read(), doc)
    }
    await mount(doc)
    await get("td").first().click()
    await key.press("End")
    await key.press("Shift+ArrowRight")
    await key.press("Shift+ArrowDown")
    await paste({ "obsidian/table": JSON.stringify({ rows: [["A","B"],["C","D"]], alignment: [null,null] }) })
    assert.deepEqual(await page.evaluate(() => cellState()), ["D",0,0])
    assert.equal(await get("td[aria-selected=true]").count(), 4)
    assert.equal(await read(), doc.replace("| 2 | keep |\n| 3 | stay |", "| A | B |\n| C | D |"))
  })

  await t.test("table pointer, Tab, Enter, arrows, escaped aliases and soft breaks", async () => {
    await mount(example)
    const selection = () => page.evaluate(() => cellState())
    const cell = get(".cm-lp-table td").first()
    const width = (await cell.boundingBox()).width
    await cell.locator("b").click()
    const [value, start, end] = await selection()
    assert.equal(value, "**B**")
    assert.equal(start, end)
    assert.ok(Math.abs((await cell.boundingBox()).width - width) < 3)
    await key.press("Tab")
    assert.deepEqual(await selection(), ["2", 0, 1])
    await key.press("Enter")
    assert.deepEqual(await selection(), ["10", 0, 2])
    await key.press("ArrowLeft")
    await key.press("ArrowLeft")
    assert.deepEqual(await selection(), ["A", 1, 1])
    await key.press("ArrowLeft")
    await key.press("ArrowLeft")
    assert.deepEqual(await selection(), ["[[Compare|Link]]", 16, 16])
    await key.press("ArrowRight")
    assert.deepEqual(await selection(), ["A", 0, 0])
    await key.press("ArrowDown")
    assert.equal(await head(), example.indexOf("\n\n<div>") + 1)
    await key.press("ArrowUp")
    assert.deepEqual(await selection(), ["A", 0, 0])
    assert.equal(await read(), example)
    await key.press("Tab")
    await key.press("ArrowLeft")
    await key.press("Shift+Enter")
    await key.type("x")
    assert.deepEqual(await selection(), ["\nx10", 2, 2])
    assert.equal(await read(), example.replace(" 10 ", " <br>x10 "))
    await key.press("Tab")
    assert.equal(await get(".cm-lp-table td .cm-lp-cell-text > br").count(), 1)
    await key.press("Enter")
    assert.deepEqual(await selection(), ["", 0, 0])
    assert.equal(await get(".cm-lp-table td").count(), 9)
    await get(".cm-lp-addColumn").click()
    assert.equal(await get(".cm-lp-table th").count(), 4)
    await get(".cm-lp-addRow").click()
    assert.equal(await get(".cm-lp-table td").count(), 16)
  })

  await t.test("visual table, inline markup, aligned cells, keyboard, structural edits and history", async () => {
    await mount(example)
    const table = get(".cm-lp-table")
    assert.equal(await table.locator("b").textContent(), "B")
    assert.equal(await table.locator("u").textContent(), "Link")
    assert.deepEqual(await table.locator("th").evaluateAll(els => els.map(el => el.style.textAlign)), ["start", "end", "center"])
    const first = table.locator("td").first()
    await first.click()
    await key.press("ControlOrMeta+a")
    await key.type("C d|D")
    await key.press("Tab")
    assert.equal(await page.evaluate(() => cellState()[0]), "2")
    assert.equal(await read(), example.replace("**B**", "C d\\|D"))
    await key.press("Escape")
    assert.equal(await table.locator(".cm-lp-cell-editor .cm-content:focus").count(), 1)
    assert.equal(await first.textContent(), "C d|D")
    for (const action of ["addRow", "removeRow", "up", "down", "left", "right", "alignCenter", "alignLeft",
      "alignRight", "ascending", "descending", "columnsAscending", "columnsDescending", "removeColumn", "addColumn"]) {
      await mount(example)
      const index = action === "ascending" ? 2 : action === "up" ? 3 : action === "alignCenter" || action === "alignRight" ? 0 : 1
      await table.locator("td").nth(index).click({ position: { x: 4, y: 7 } })
      await table.locator("select").selectOption(action)
      const changed = await read()
      assert.notEqual(changed, example, action)
      assert.ok(changed.endsWith(example.slice(example.indexOf("<div>"))))
      assert.equal(await run("undo"), true)
      assert.equal(await read(), example)
      assert.equal(await run("redo"), true)
      assert.equal(await read(), changed)
    }
    await mount("Start\n\n")
    await cursor(7)
    assert.ok(await run("insertTable"))
    assert.equal(await table.locator("td").count(), 2)
    await table.locator("select").selectOption("source")
    assert.match(await get(".cm-content").innerText(), /---/)
  })
  assert.deepEqual(errors, [])
})
