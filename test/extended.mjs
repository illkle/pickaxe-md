import { readFile } from "node:fs/promises"
import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"

test("Extended Live Preview in Chrome", async t => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { EditorView } from "@codemirror/view"
      import { EditorState } from "@codemirror/state"
      import { extensions } from "./demo/extensions.js"
      import { setPreviewMode } from "pickaxe-md/core"
      import { foldAll, toggleFold, unfoldAll } from "pickaxe-md/folding"
      import { insertCallout } from "pickaxe-md/callouts"
      import { insertTable } from "pickaxe-md/tables"
      import { undo, redo } from "@codemirror/commands"
      window.mode = value => view.dispatch({effects:setPreviewMode.of(value)})
      window.commands = { foldAll, toggleFold, unfoldAll, insertCallout, insertTable, undo, redo }
      window.mount = (doc, opts) => {
        window.view?.destroy()
        window.events = []
        const host = {
          format: opts.format,
          open: target => events.push(target),
          suggest: query => [{target: "My Note#Title", label: "Alias"}],
          preview(target, signal) {
            signal.addEventListener("abort", () => events.push("cancelled"))
            return "Preview of " + target.path
          },
          image(path, signal) {
            signal.addEventListener("abort", () => events.push("aborted"))
            if (path === "missing.png") return
            return Promise.resolve("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==")
          },
        }
        window.view = new EditorView({ parent: document.body, doc,
          extensions: [extensions({}, host), EditorState.readOnly.of(!!opts.readOnly)] })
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
  const head = () => page.evaluate(() => view.state.selection.main.head)
  const run = name => page.evaluate(name => commands[name](view), name)
  const cursor = anchor => page.evaluate(anchor => view.dispatch({ selection: { anchor } }), anchor)
  const mode = value => page.evaluate(value => window.mode(value), value)
  const key = page.keyboard
  const get = selector => page.locator(selector)
  const example = await readFile(new URL("./fixtures/Extended.md", import.meta.url), "utf8")
  const modifier = { modifiers: ["ControlOrMeta"] }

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
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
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

  await t.test("picker edits only the color prefix and undo restores it", async () => {
    await mount("==old== and ==🔵blue==")
    await cursor(3)
    await get(".cm-lp-swatch").selectOption("🟢")
    assert.equal(await read(), "==🟢old== and ==🔵blue==")
    await cursor((await read()).indexOf("blue"))
    await get(".cm-lp-swatch").selectOption("")
    assert.equal(await read(), "==🟢old== and ==blue==")
    await run("undo")
    assert.equal(await read(), "==🟢old== and ==🔵blue==")
  })

  await t.test("internal targets, title chains, hover cancellation and completions", async () => {
    const doc = "Start\n\n# Parent\n\n## Child\n\nline ^x\n\n[[#Parent#Child|head]] [[#^x]] [alias](My%20Note.md#^id)"
    await mount(doc)
    const links = get(".cm-lp-internal")
    assert.deepEqual(await links.allTextContents(), ["head", "^x", "alias"])
    await links.first().click(modifier)
    assert.equal(await head(), doc.indexOf("## Child"))
    await links.nth(1).click(modifier)
    assert.equal(await head(), doc.indexOf("^x"))
    await links.last().click(modifier)
    assert.deepEqual(await page.evaluate(() => events[0]), { path: "My Note.md", headings: [], block: "id" })
    await links.last().hover()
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

  await t.test("nested callout toggles are independent and insertion is undoable", async () => {
    await mount(example)
    const title = get("button.cm-lp-callout-icon")
    const visible = () => get(".cm-lp-callout").allTextContents()
    assert.ok(!(await visible()).includes("Hidden content"))
    await title.nth(1).click()
    assert.ok((await visible()).includes("Hidden content"))
    await title.first().click()
    assert.equal(await title.count(), 1)
    await title.first().click()
    assert.ok((await visible()).includes("Hidden content"))
    assert.equal(await read(), example)
    await mount("one\ntwo")
    await key.press("ControlOrMeta+a")
    await run("insertCallout")
    assert.equal(await read(), "> [!note]\n> one\n> two")
    await run("undo")
    assert.equal(await read(), "one\ntwo")
  })

  await t.test("sanitized HTML, rich paste and drop, plain paste and read-only", async () => {
    const doc = "x\n\n<div onclick='bad()'><strong>Hello</strong><script>bad()</script><img src=x onerror='bad()'></div>"
    await mount(doc)
    assert.equal(await get(".cm-lp-html").textContent(), "Hello")
    assert.equal(await get(".cm-lp-html :is(script,img,[onclick])").count(), 0)
    await mode("source")
    assert.equal(await read(), doc)
    const paste = (type, rich = true) => page.evaluate(([type, rich]) => {
      const transfer = new DataTransfer()
      transfer.setData("text/plain", "plain")
      if (rich) transfer.setData("text/html", "<strong>bold</strong><script>bad()</script>")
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
    await paste("paste", false)
    assert.equal(await read(), "plain")
    await mount(example, {readOnly: true})
    await paste("paste")
    assert.equal(await read(), example)
    assert.equal(await get(".cm-lp-table select,.cm-lp-table input,.cm-lp-swatch").count(), 0)
    assert.equal(await run("insertTable"), false)
  })

  await t.test("visual table, inline markup, aligned cells, keyboard, structural edits and history", async () => {
    await mount(example)
    const table = get(".cm-lp-table")
    assert.equal(await table.locator("b").textContent(), "B")
    assert.equal(await table.locator("u").textContent(), "Link")
    assert.deepEqual(await table.locator("th").evaluateAll(els => els.map(el => el.style.textAlign)), ["left", "right", "center"])
    const first = table.locator("td").first()
    await first.click()
    await key.type("C d|D")
    await key.press("Tab")
    assert.equal(await table.locator("input").inputValue(), "2")
    assert.equal(await read(), example.replace("**B**", "C d\\|D"))
    await key.press("Escape")
    assert.equal(await first.textContent(), "C d|D")
    for (const action of ["addRow", "removeRow", "up", "down", "left", "right", "alignCenter", "alignLeft",
      "alignRight", "ascending", "descending", "columnsAscending", "columnsDescending", "removeColumn", "addColumn"]) {
      await mount(example)
      const index = action === "ascending" ? 2 : action === "up" ? 3 : action === "alignCenter" || action === "alignRight" ? 0 : 1
      await table.locator("td").nth(index).focus()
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
