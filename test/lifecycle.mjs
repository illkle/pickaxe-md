import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"

test("destroy releases parent editors, active table cells and their DOM", async t => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { EditorView } from "@codemirror/view"
      import { extensions } from "./demo/extensions.js"
      const refs = []
      const config = extensions({ appearance: "dark" })
      window.mount = () => {
        window.view = new EditorView({ parent: document.body, extensions: config,
          doc: "top\\n\\n> [!note] Title\\n> **Body**\\n\\n| A | B |\\n| --- | --- |\\n| text | 1 |\\n\\nend" })
      }
      window.dispose = () => {
        const cell = document.querySelector(".cm-lp-cell-editor")
        const child = cell && EditorView.findFromDOM(cell)
        if (!child || child === view) throw Error("Missing cell editor")
        refs.push([view, view.dom, child, child.dom].map(el => new WeakRef(el)))
        view.destroy()
        window.view = null
      }
      window.retained = () => refs.flat().filter(ref => ref.deref()).length
    ` }, bundle: true, write: false,
  })
  const browser = await chromium.launch({ channel: "chrome", headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  await page.setContent("<!doctype html><body></body>")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const session = await page.context().newCDPSession(page)
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => mount())
    await page.locator("td").first().click({ timeout: 3000 })
    await page.keyboard.type("x")
    await page.evaluate(() => dispose())
  }
  assert.equal(await page.locator(".cm-editor").count(), 0)
  // Allow animation frames, clipboard/gesture timers and parser tasks to finish.
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(150)
    await session.send("HeapProfiler.collectGarbage")
    if (!await page.evaluate(() => retained())) break
  }
  const retained = await page.evaluate(() => retained())
  t.diagnostic("Retained " + retained + " of 80 weak references after forced collection")
  assert.equal(retained, 0)
  assert.deepEqual(errors, [])
})
