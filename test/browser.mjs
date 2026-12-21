import { readFile } from "node:fs/promises"
import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"

test("Chrome editing interactions", async t => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { EditorView } from "@codemirror/view"
      import { core, setPreviewMode } from "pickaxe-md/core"
      window.mount = (doc, options) => {
        window.view?.destroy()
        window.events = []
        window.view = new EditorView({ parent: document.body, doc,
          extensions: core({ onOpenLink: value => events.push(value), onTagClick: value => events.push(value), ...options }) })
        view.focus()
      }
      window.source = () => view.dispatch({effects: setPreviewMode.of("source")})
    ` },
    bundle: true, write: false,
  })
  const browser = await chromium.launch({ channel: "chrome", headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(4000)
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  page.on("console", e => { if (e.type() === "error") errors.push(e.text()) })
  await page.setContent("<!doctype html><body></body>")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const mount = (doc = "", options = {}) => page.evaluate(([doc, options]) => window.mount(doc, options), [doc, options])
  const read = () => page.evaluate(() => view.state.sliceDoc())
  const cursors = () => page.evaluate(() => view.state.selection.ranges.length)
  const key = page.keyboard
  for (const [typed, expected] of [["(", "()"], ['"', '""'], ["[", "[]"], ["**bold", "**bold"],
    ["*em", "*em*"], ["* list", "* list*"], ["%%note%%", "%%note%%"], ["==mark==", "==mark=="], ["~~gone", "~~gone"], ["==mark", "==mark"], ["`code", "`code`"]]) {
    await mount()
    await key.type(typed)
    assert.equal(await read(), expected, typed)
  }
  for (const delimiter of ["*", "==", "~~", "%%", "**", "`"]) {
    await mount()
    await key.type(delimiter)
    await key.press("Backspace")
    assert.equal(await read(), delimiter.slice(0, -1), delimiter)
  }
  for (const fence of ["```", "~~~"]) {
    await mount()
    await key.type(fence)
    assert.equal(await read(), fence === "~~~" ? "~~~" : "```\n```")
  }
  await t.test("reference pairing at each key, including fences and wrapping selections", async () => {
    for (const [typed, steps] of [
      ["**a**", ["**","**","**a","**a*","**a**"]],
      ["_a_", ["__","_a_","_a_"]],
      ["```js", ["``","``","```\n```","```j\n```","```js\n```"]],
      ["==a==", ["=","==","==a","==a=","==a=="]],
    ]) {
      await mount()
      for (let i = 0; i < typed.length; i++) {
        await key.type(typed[i])
        assert.deepEqual(await page.evaluate(() => [view.state.sliceDoc(), view.state.selection.main.head]), [steps[i],i+1])
      }
    }
    for (const mark of ["*", "_", "=", "~", "%", "`"]) {
      await mount("one")
      await key.press("ControlOrMeta+a")
      for (let i = 1; i <= 2; i++) {
        await key.type(mark)
        assert.equal(await read(), mark.repeat(i) + "one" + mark.repeat(i))
      }
    }
    await mount("> ")
    await key.press("End")
    await key.type("```")
    assert.equal(await read(), "> ```\n> ```")
  })
  await mount("bold")
  await key.press("ControlOrMeta+a")
  await key.press("ControlOrMeta+b")
  assert.equal(await read(), "**bold**")
  await key.press("ControlOrMeta+i")
  assert.equal(await read(), "***bold***")
  await key.press("ControlOrMeta+i")
  assert.equal(await read(), "**bold**")
  await key.press("ControlOrMeta+b")
  assert.equal(await read(), "bold")
  await key.press("ControlOrMeta+i")
  assert.equal(await read(), "*bold*")
  await key.press("ControlOrMeta+i")
  assert.equal(await read(), "bold")
  await mount("**")
  await key.press("ArrowRight")
  await key.type(" ")
  assert.equal(await read(), "* *")
  await mount("one")
  await key.press("ControlOrMeta+a")
  await key.type("**")
  assert.equal(await read(), "**one**")
  await mount()
  await key.type("**bold** and *italic*")
  assert.equal(await read(), "**bold** and *italic*")
  await mount()
  await key.press("ControlOrMeta+b")
  await key.type("bold")
  await key.press("ControlOrMeta+b")
  await key.type(" normal")
  assert.equal(await read(), "**bold** normal")
  const rows = page.locator(".cm-line")
  // Based on manual checks in Obsidian 1.15.1. Positions are offsets in the original Markdown.
  const step = async (press, doc, head, visible, level = 0) => {
    await key.press(press)
    const actual = await page.evaluate(() => ({
      doc: view.state.sliceDoc(),
      head: view.state.selection.main.head,
      visible: [...view.contentDOM.querySelectorAll(".cm-line")].map(el => el.textContent).join("\n"),
    }))
    assert.deepEqual(actual, { doc, head, visible }, press)
    assert.equal(await page.locator(".cm-lp-heading").count(), level ? 1 : 0, press)
    if (level) assert.equal(await page.locator(".cm-lp-h" + level).count(), 1, press)
  }
  await t.test("direction follows the first strong letter after a task and survives mode changes", async () => {
    const doc = "abc\n- [x] שלום\n123\n\n> مرحبا\n## a עולם\nש漢字לום"
    const directions = () => rows.evaluateAll(nodes => nodes.map(el => getComputedStyle(el).direction))
    for (const mode of ["live", "source"]) {
      await mount(doc, { mode })
      assert.deepEqual(await directions(), ["ltr", "rtl", "rtl", "rtl", "rtl", "ltr", "rtl"])
      await page.evaluate(() => view.dispatch({ selection: { anchor: view.state.doc.length - 4 } }))
      await key.press("Shift+ArrowLeft")
      assert.deepEqual(await page.evaluate(() => {
        const { anchor, head } = view.state.selection.main
        return [anchor, head]
      }), [doc.length - 4, doc.length - 3])
      assert.equal(await read(), doc)
    }
    for (const direction of ["ltr", "rtl"]) {
      await mount(doc, { direction })
      assert.deepEqual(await directions(), Array(7).fill(direction))
    }
  })
  await t.test("a visual edge does not land inside the last run of a mixed-direction line", async () => {
    const doc = "שלום abc אבג test"
    await mount(doc)
    const selection = () => page.evaluate(() => {
      const { anchor, head } = view.state.selection.main
      return [anchor, head]
    })
    await key.press("End")
    assert.deepEqual(await selection(), [doc.length, doc.length])
    await key.press("Shift+Home")
    assert.deepEqual(await selection(), [doc.length, 0])
    if (process.platform !== "darwin") return
    await page.evaluate(() => view.dispatch({ selection: { anchor: 5 } }))
    await key.press("Shift+Meta+ArrowLeft")
    assert.deepEqual(await selection(), [5, 0])
    await key.press("Meta+ArrowRight")
    assert.deepEqual(await selection(), [doc.length, doc.length])
    await page.evaluate(() => view.dispatch({ selection: { anchor: 5 } }))
    await key.press("Meta+Delete")
    assert.equal(await read(), doc.slice(0, 5))
  })
  await t.test("IME replacement across list items renumbers following siblings as one undo step", async () => {
    const session = await page.context().newCDPSession(page)
    const doc = "1. a\n2. two\n3. third\n4. four"
    for (const mode of ["live", "source"]) {
      await mount(doc, { mode })
      await page.evaluate(() => view.dispatch({ selection: { anchor: 8, head: 20 } }))
      for (const text of ["k", "ka", "か", "かんじ", "漢字"]) {
        await session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
        assert.equal(await read(), "1. a\n2. " + text + "\n3. four")
        assert.equal(await page.evaluate(() => view.state.selection.main.head), 8 + text.length)
      }
      await session.send("Input.insertText", { text: "漢字" })
      await key.press("ControlOrMeta+z")
      assert.equal(await read(), doc)
      await key.press("ControlOrMeta+Shift+z")
      assert.equal(await read(), "1. a\n2. 漢字\n3. four")
    }
    await session.detach()
  })
  await t.test("heading typography and cursor positions after each keystroke", async () => {
    await mount()
    const height = async () => (await rows.first().boundingBox()).height
    const normal = await height()
    await step("#", "#", 1, "#", 1)
    const h1 = await height()
    assert.ok(h1 > normal)
    await step("Space", "# ", 2, "# ", 1)
    assert.equal(await height(), h1)
    await step("a", "# a", 3, "# a", 1)
    assert.equal(await height(), h1)
    await step("Backspace", "# ", 2, "# ", 1)
    await step("Backspace", "#", 1, "#", 1)
    assert.equal(await height(), h1)
    await step("#", "##", 2, "##", 2)
    const h2 = await height()
    assert.ok(h2 < h1 && h2 > normal)
    await step("Space", "## ", 3, "## ", 2)
    await step("Enter", "## \n", 4, "## \n", 2)
    await step("ArrowLeft", "## \n", 3, "## \n", 2)
    await step("a", "## a\n", 4, "## a\n", 2)
    await step("ArrowRight", "## a\n", 5, "a\n", 2)
    assert.equal(await height(), h2)
    await step("ArrowLeft", "## a\n", 4, "## a\n", 2)
    await mount()
    await step("#", "#", 1, "#", 1)
    await step("a", "#a", 2, "#a", 0)
    assert.equal(await page.locator(".cm-lp-tag").textContent(), "#a")
    assert.equal(await height(), normal)
    await step("Backspace", "#", 1, "#", 1)
    await step("Backspace", "", 0, "", 0)
    await mount("\n# Heading")
    const doc = "\n# Heading"
    await step("ArrowDown", doc, 3, doc, 1)
    await step("ArrowLeft", doc, 2, doc, 1)
    await step("ArrowLeft", doc, 1, doc, 1)
    await step("ArrowLeft", doc, 0, "\nHeading", 1)
    await step("ArrowRight", doc, 1, doc, 1)
  })
  await t.test("moving one character at a time through inline formatting", async () => {
    const doc = " **bold** and *italic*"
    await mount(doc)
    for (const direction of [1, -1]) {
      for (let i = 1; i <= 10; i++) {
        const head = direction === 1 ? i : 10 - i
        const revealed = head >= 1 && head <= 9
        await step(direction === 1 ? "ArrowRight" : "ArrowLeft", doc, head,
          revealed ? " **bold** and italic" : " bold and italic")
      }
    }
  })
  await mount("one\ntwo")
  await rows.nth(1).click({ modifiers: ["Alt"], position: { x: 8, y: 6 } })
  assert.equal(await cursors(), 2)
  await key.type("Z")
  assert.equal((await read()).match(/Z/g).length, 2)
  await key.press("Escape")
  assert.equal(await cursors(), 1)
  await key.press("ControlOrMeta+z")
  assert.equal(await read(), "one\ntwo")
  await key.press("ControlOrMeta+Shift+z")
  assert.equal((await read()).match(/Z/g).length, 2)
  await mount("first\nsecond\nthird")
  const top = await rows.first().boundingBox()
  const bottom = await rows.last().boundingBox()
  await key.down("Shift")
  await key.down("Alt")
  await page.mouse.move(top.x + 5, top.y + top.height / 2)
  await page.mouse.down()
  await page.mouse.move(bottom.x + 22, bottom.y + bottom.height / 2, { steps: 4 })
  await page.mouse.up()
  await key.up("Alt")
  await key.up("Shift")
  assert.equal(await cursors(), 3)
  await mount("- parent\n    - " + "wrapped text ".repeat(10), { readableLineLength: 25 })
  const heights = await page.locator(".cm-lp-guides").evaluate(line => [
    line.offsetHeight, parseFloat(getComputedStyle(line.querySelector(".cm-lp-indent"), "::before").height), parseFloat(getComputedStyle(line).lineHeight),
  ])
  assert.ok(heights[0] > heights[2] * 2)
  assert.ok(Math.abs(heights[0] - heights[1]) < 1)
  const starts = await rows.last().evaluate(line => {
    const text = line.lastChild
    const range = document.createRange()
    range.setStart(text, text.textContent.indexOf("wrapped"))
    range.setEnd(text, text.length)
    return Array.from(range.getClientRects(), rect => rect.left)
  })
  assert.ok(starts.length > 1)
  assert.ok(Math.abs(starts[0] - starts[1]) < 3, JSON.stringify(starts))
  await mount("\n> > " + "wrapped text ".repeat(10), { readableLineLength: 25 })
  const quote = page.locator(".cm-lp-quote-row")
  const [height, bar] = await quote.evaluate(line => [line.offsetHeight, parseFloat(getComputedStyle(line, "::after").height)])
  assert.ok(height > 48 && Math.abs(height - bar) < 1)
  await mount("\n- [?] title\n  - item\n\n**bold** and _em_ [site](https://example.org)")
  await page.locator(".cm-lp-task").click()
  assert.match(await read(), /- \[ \] title/)
  await page.locator(".cm-lp-link").click({ modifiers: ["ControlOrMeta"] })
  assert.deepEqual(await page.evaluate(() => events), ["https://example.org"])
  await page.locator(".cm-lp-strong").click()
  await page.waitForFunction(() => document.querySelector(".cm-line:last-child")?.textContent === "**bold** and em site")
  await page.evaluate(() => window.source())
  assert.equal(await rows.last().textContent(), "**bold** and _em_ [site](https://example.org)")
  await mount("", { autoPair: false })
  await key.type("[")
  assert.equal(await read(), "[")
  await t.test("formatting at word edges, inside existing spans, across lines and with reversed selections", async () => {
    for (const [doc, anchor, head, command, expected, a, h] of [
      ["Some word", 7, 7, "b", "Some **word**", 9, 9],
      ["Some word", 9, 9, "b", "Some **word**", 13, 13],
      ["a **two words**", 8, 8, "b", "a two words", 6, 6],
      ["***both***", 4, 4, "i", "**both**", 3, 3],
      ["a **word", 8, 8, "b", "a word", 6, 6],
      ["a b c d", 6, 1, "b", "a **b c** d", 7, 4],
      ["*a* b", 0, 5, "i", "*a b*", 1, 4],
      ["- first\n- second", 0, 16, "b", "- **first**\n- **second**", 0, 22],
      ["# Heading", 0, 9, "b", "# **Heading**", 0, 11],
    ]) {
      await mount(doc)
      await page.evaluate(([anchor,head]) => view.dispatch({ selection: {anchor,head} }), [anchor,head])
      await key.press("ControlOrMeta+" + command)
      assert.equal(await read(), expected, doc)
      assert.deepEqual(await page.evaluate(() => {
        const { anchor,head } = view.state.selection.main
        return [anchor,head]
      }), [a,h], doc)
      await key.press("ControlOrMeta+z")
      assert.equal(await read(), doc)
    }
  })

  await t.test("a mouse selection uses the original layout until release and includes complete delimiters", async () => {
    const selection = () => page.evaluate(() => {
      const { anchor, head } = view.state.selection.main
      return [anchor, head]
    })
    for (const [markdown, cls] of [
      ["**strong**", "strong"], ["~~strike~~", "strike"], ["***triple***", "strong"],
      ["==🟢lime==", "highlight"], ["`code`", "code"],
    ]) {
      const doc = "x\n\na " + markdown + " tail\n\ny"
      await mount(doc)
      const mark = page.locator(".cm-lp-" + cls + ":not(.cm-lp-mark)")
      await mark.dblclick()
      await page.waitForFunction(() => !!view.contentDOM.querySelector(".cm-lp-mark"))
      assert.deepEqual(await selection(), [5, 5 + markdown.length], markdown)
      await mark.click({ clickCount: 3 })
      assert.deepEqual(await selection(), [3, doc.indexOf("\n\ny")])
      assert.equal(await read(), doc)
    }
    await mount("x\n\n# Heading\n\ny")
    await page.locator(".cm-lp-heading").dblclick()
    await page.waitForFunction(() => document.querySelector(".cm-lp-h1")?.textContent === "# Heading")
    assert.deepEqual(await selection(), [5, 12])
    await mount("x\n\na **strong** end\n\ny")
    const row = page.locator(".cm-line").nth(2)
    const word = await row.locator(".cm-lp-strong").boundingBox()
    const { mouse } = page
    await mouse.move(word.x + word.width / 2, word.y + word.height / 2)
    await mouse.down()
    await mouse.move(word.x + word.width / 2 + 32, word.y + word.height / 2, { steps: 6 })
    assert.equal(await row.textContent(), "a strong end")
    await mouse.up()
    await page.waitForFunction(() => !!view.contentDOM.querySelector(".cm-lp-mark"))
    const [anchor, head] = await selection()
    assert.ok(anchor > 6 && head >= 15)
    assert.equal(await row.textContent(), "a **strong** end")
    await mount("x\n\n**word**")
    await page.locator(".cm-lp-strong").dblclick()
    await key.type("z")
    assert.equal(await read(), "x\n\n**z**")
    await mount("fresh")
    assert.equal(await read(), "fresh")
  })

  await t.test("preview links open on plain and middle clicks, raw links and modifiers allow editing", async () => {
    const doc = "x\n\n[site](https://example.org) #test"
    await mount(doc)
    const link = page.locator(".cm-lp-link")
    const events = () => page.evaluate(() => window.events)
    await link.click()
    assert.equal(await page.evaluate(() => view.state.selection.main.head), 0)
    await link.click({ button: "middle" })
    assert.deepEqual(await events(), ["https://example.org", "https://example.org"])
    await link.click({ modifiers: ["Shift"] })
    await page.waitForFunction(() => !!view.contentDOM.querySelector("[data-lp-editing]"))
    await link.click()
    assert.equal((await events()).length, 2)
    await page.locator(".cm-lp-tag").click()
    assert.equal((await events()).at(-1), "test")
    await page.evaluate(() => source())
    const point = await page.evaluate(() => view.coordsAtPos(6))
    await key.down("ControlOrMeta")
    await page.mouse.click(point.left, (point.top + point.bottom) / 2)
    await key.up("ControlOrMeta")
    assert.equal((await events()).at(-1), "https://example.org")
    assert.equal(await read(), doc)
  })

  await t.test("mail links distinguish a real address from a relative path or incomplete domain", async () => {
    const doc = "x\n\na@b.c user@host.x1 <name@local> <valid@example.org>\n\n[a]: path@a.com\n\n[b]: <b@a.com>"
    await mount(doc)
    const list = page.locator("[data-lp-url]")
    const links = () => list.evaluateAll(els => els.map(el => [el.innerText, el.dataset.lpUrl]))
    const expected = [["valid@example.org", "mailto:valid@example.org"], ["b@a.com", "mailto:b@a.com"]]
    assert.deepEqual(await links(), expected)
    await list.first().click()
    await list.last().click()
    assert.deepEqual(await page.evaluate(() => window.events), expected.map(([, url]) => url))
    await page.evaluate(() => source())
    for (const text of ["a@b.c", "name@local", "path@a.com", "valid@example.org", "b@a.com"]) {
      const coords = await page.evaluate(pos => view.coordsAtPos(pos), doc.indexOf(text) + 2)
      await key.down("ControlOrMeta")
      await page.mouse.click(coords.left, (coords.top + coords.bottom) / 2)
      await key.up("ControlOrMeta")
    }
    assert.deepEqual(await page.evaluate(() => window.events), [...expected, ...expected].map(([, url]) => url))
    assert.equal(await read(), doc)
  })

  await t.test("reference links open the same target from preview, the definition and raw source", async () => {
    const doc = 'x\n\n[alias][Ref]\n\n[ref]: https://example.org "Title"'
    await mount(doc)
    await page.locator(".cm-lp-link").first().click()
    await page.locator(".cm-lp-link-definition .cm-lp-destination").click()
    assert.equal(await page.evaluate(() => view.state.selection.main.head), 0)
    await page.evaluate(() => source())
    for (const pos of [doc.indexOf("alias") + 2, doc.indexOf("example") + 2]) {
      const point = await page.evaluate(pos => view.coordsAtPos(pos), pos)
      await key.down("ControlOrMeta")
      await page.mouse.click(point.left, (point.top + point.bottom) / 2)
      await key.up("ControlOrMeta")
    }
    assert.deepEqual(await page.evaluate(() => window.events), Array(4).fill("https://example.org"))
    assert.equal(await read(), doc)
  })

  await t.test("headings preserve extra spaces, tab separators, and the weight and size of inline spans", async () => {
    const doc = "x\n\n##  A **word** `code` #tag ##\n\n###\tplain\n\n###     "
    await mount(doc)
    assert.equal(await rows.nth(2).innerText(), " A word code #tag ")
    assert.equal(await rows.nth(4).locator(".cm-lp-heading").count(), 0)
    assert.equal(await rows.nth(6).innerText(), "###     ")
    const sizes = await rows.nth(2).evaluate(line => {
      const styles = name => getComputedStyle(line.querySelector(".cm-lp-" + name))
      return ["heading", "strong", "code", "tag"].map(name => [styles(name).fontSize, styles(name).fontWeight])
    })
    for (const [size] of sizes) assert.equal(size, sizes[0][0])
    assert.equal(sizes[1][1], "880")
    await rows.nth(2).locator(".cm-lp-tag-start").click()
    assert.deepEqual(await page.evaluate(() => window.events), ["tag"])
    assert.equal(await read(), doc)
  })

  await t.test("the destination icon has its own cursor position and click target", async () => {
    const doc = "[Test](https://link.test) end"
    const icon = page.locator(".cm-lp-link-icon")
    for (const options of [{}, { button: "middle" }, { modifiers: ["ControlOrMeta"] }]) {
      await mount(doc)
      await page.evaluate(() => view.dispatch({ selection: { anchor: 28 } }))
      assert.notEqual(await icon.evaluate(el => getComputedStyle(el).maskImage), "none")
      await icon.click(options)
      assert.deepEqual(await page.evaluate(() => [window.events, view.state.selection.main.head]),
        [["https://link.test"], options.button ? 28 : 25])
      assert.equal(await read(), doc)
    }
  })

  await t.test("reference note layout and marker reveal", async () => {
    const doc = await readFile(new URL("./fixtures/Compare.md", import.meta.url), "utf8")
    await page.setViewportSize({ width: 700, height: 800 })
    await page.emulateMedia({ colorScheme: "dark" })
    await mount(doc)
    await page.evaluate(() => document.fonts.ready)
    const scroller = page.locator(".cm-scroller")
    const style = (locator, prop) => locator.evaluate((el, prop) => getComputedStyle(el)[prop], prop)
    const background = () => style(page.locator(".cm-editor"), "backgroundColor")
    assert.equal(await background(), "rgb(28, 28, 28)")
    assert.equal(await style(scroller, "lineHeight"), "24px")
    // Centers relative to the first line of the same note in Obsidian 1.15.1 on macOS.
    const center = async locator => {
      const box = await locator.boundingBox()
      return box.y + box.height / 2
    }
    const start = await center(rows.first())
    for (const [locator, offset] of [
      [page.locator(".cm-lp-h1").first(), 68], [rows.nth(4), 119],
      [page.locator(".cm-lp-task").first(), 169], [rows.nth(10), 274],
      [rows.nth(12), 323], [rows.nth(15), 395],
      [page.locator(".cm-lp-comment .cm-lp-h1"), 487], [page.locator(".cm-lp-rule"), 562],
    ]) {
      const actual = await center(locator) - start
      assert.ok(Math.abs(actual - offset) <= 5, locator + " offset " + actual)
    }
    const heading = rows.nth(2)
    const before = await heading.boundingBox()
    await heading.locator(".cm-lp-heading").first().click()
    await page.waitForFunction(() => document.querySelector(".cm-lp-h1")?.textContent.startsWith("# Heading"))
    assert.ok((await heading.textContent()).startsWith("# Heading"))
    assert.equal((await heading.boundingBox()).height, before.height)
    await rows.nth(4).locator(".cm-lp-strong").click()
    await page.waitForFunction(() => document.querySelectorAll(".cm-line")[4]?.textContent.includes("**bold**"))
    assert.equal(await rows.nth(4).textContent(), "Normal **bold** and italic then strike and color.")
    await rows.nth(7).click()
    assert.equal(await page.locator(".cm-lp-task:checked").count(), 2)
    await page.emulateMedia({ colorScheme: "light" })
    assert.equal(await background(), "rgb(255, 255, 255)")
    assert.equal(await read(), doc)
    await page.evaluate(() => window.source())
    assert.deepEqual(await rows.allTextContents(), doc.split("\n"))
    await mount(doc, { appearance: "dark" })
    assert.equal(await background(), "rgb(28, 28, 28)")
    await mount(doc, { appearance: false })
    assert.equal(await background(), "rgba(0, 0, 0, 0)")
  })
  assert.deepEqual(errors, [])
})
