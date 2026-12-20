import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"

// Each array in Navigation.json records the head after successive keystrokes
// in the same tiny note in Obsidian 1.15.1. Plain horizontal steps default
// to one UTF-16 unit. Shift keeps the original anchor. Live inherits Source
// traces unless the preview changed a position. Only test data is needed.
function traces(fixture, mode, size) {
  const paths = {
    ArrowRight: Array.from({ length: size }, (_, i) => i + 1),
    ArrowLeft: Array.from({ length: size }, (_, i) => size - i - 1),
    ...fixture.source,
    ...fixture[mode],
  }
  for (const key of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"]) {
    paths["Shift+" + key] ??= paths[key]
  }
  return paths
}

const skip = process.platform !== "darwin" && "The recorded Option shortcuts and font metrics are from macOS"
test("Obsidian navigation traces in Chrome", { skip }, async t => {
  const fixtures = JSON.parse(await readFile(new URL("./fixtures/Navigation.json", import.meta.url), "utf8"))
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { EditorView } from "@codemirror/view"
      import { extensions } from "./demo/extensions.js"
      import { setPreviewMode } from "pickaxe-md/core"
      window.setup = async ([doc, mode]) => {
        window.view?.destroy()
        window.view = new EditorView({doc, parent: document.body, extensions: extensions({appearance: "dark"})})
        view.focus()
        if (mode === "source") view.dispatch({effects: setPreviewMode.of(mode)})
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      }
    ` },
    bundle: true, write: false,
  })
  const browser = await chromium.launch({ channel: "chrome", headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 720, height: 1300 }, serviceWorkers: "block" })
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  page.on("console", event => { if (event.type() === "error") errors.push(event.text()) })
  await page.route("**/*", route => route.abort())
  await page.setContent("<!doctype html><body style='margin:0'></body>")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })

  for (const mode of ["live", "source"]) {
    await t.test(mode, async t => {
      let count = 0
      for (const fixture of fixtures) {
        if (!fixture[mode]) continue
        const doc = "x\n\n" + fixture.sample + "\n\ny"
        await page.evaluate(args => setup(args), [doc, mode])
        for (const [key, steps] of Object.entries(traces(fixture, mode, doc.length))) {
          const start = /Left$|Up$/.test(key) ? doc.length : 0
          await page.evaluate(anchor => view.dispatch({ selection: { anchor } }), start)
          for (const [i, head] of steps.entries()) {
            await page.keyboard.press(key)
            const actual = await page.evaluate(() => {
              const { state } = view
              return [state.sliceDoc(), ...state.selection.ranges.map(r => [r.anchor, r.head])]
            })
            assert.deepEqual(actual, [doc, [key.startsWith("Shift+") ? start : head, head]],
              mode + " " + key + " step " + (i + 1) + " in " + JSON.stringify(fixture.sample))
            count++
          }
        }
      }
      t.diagnostic(count + " steps checked against the Markdown, selection anchor and head")
    })
  }
  assert.deepEqual(errors, [])
})
