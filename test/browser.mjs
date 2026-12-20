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
          extensions: core({ onOpenLink: value => events.push(value), ...options }) })
        view.focus()
      }
      window.source = () => view.dispatch({effects: setPreviewMode.of("source")})
    ` },
    bundle: true, write: false,
  })
  const browser = await chromium.launch({ channel: "chrome", headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  page.on("console", e => { if (e.type() === "error") errors.push(e.text()) })
  await page.setContent("<!doctype html><body></body>")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const mount = (doc = "", options = {}) => page.evaluate(([doc, options]) => window.mount(doc, options), [doc, options])
  const read = () => page.evaluate(() => view.state.sliceDoc())
  const cursors = () => page.evaluate(() => view.state.selection.ranges.length)
  const key = page.keyboard
  for (const [typed, expected] of [["(", "()"], ['"', '""'], ["[", "[]"], ["**bold", "**bold**"],
    ["*em", "*em*"], ["* list", "* list"], ["%%note%%", "%%note%%"], ["==mark==", "==mark=="], ["~~gone", "~~gone~~"], ["==mark", "==mark=="], ["`code", "`code`"]]) {
    await mount()
    await key.type(typed)
    assert.equal(await read(), expected, typed)
  }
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
  await mount("one\ntwo")
  const rows = page.locator(".cm-line")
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
  await mount("- parent\n  - " + "wrapped text ".repeat(10), { readableLineLength: 25 })
  const heights = await page.locator(".cm-lp-guides").evaluate(line => [
    line.offsetHeight, parseFloat(getComputedStyle(line, "::before").height), parseFloat(getComputedStyle(line).lineHeight),
  ])
  assert.ok(heights[0] > heights[2] * 2)
  assert.ok(Math.abs(heights[0] - heights[1]) < 1)
  await mount("\n- [?] title\n  - item\n\n**bold** and _em_ [site](https://example.org)")
  await page.locator(".cm-lp-task").click()
  assert.match(await read(), /- \[ \] title/)
  await page.locator(".cm-lp-link").click({ modifiers: ["ControlOrMeta"] })
  assert.deepEqual(await page.evaluate(() => events), ["https://example.org"])
  await page.locator(".cm-lp-strong").click()
  assert.equal(await rows.last().textContent(), "**bold** and em site")
  await page.evaluate(() => window.source())
  assert.equal(await rows.last().textContent(), "**bold** and _em_ [site](https://example.org)")
  await mount("", { autoPair: false })
  await key.type("[")
  assert.equal(await read(), "[")
  assert.deepEqual(errors, [])
})
