import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"

// Each array in Navigation.json records the head after successive keystrokes
// in the same tiny note in Obsidian 1.15.1. Plain horizontal steps default
// to one UTF-16 unit. Shift keeps the original anchor. Live inherits Source
// traces unless the preview changed a position. Only test data is needed.
function traces(fixture, mode, size, wrapped) {
  const paths = wrapped ? { ...fixture[mode] } : {
    ArrowRight: Array.from({ length: size }, (_, i) => i + 1),
    ArrowLeft: Array.from({ length: size }, (_, i) => size - i - 1),
    ...fixture.source,
    ...fixture[mode],
  }
  for (const key of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Control+ArrowLeft", "Control+ArrowRight"]) {
    if (paths[key]) paths["Shift+" + key] ??= paths[key]
  }
  return paths
}

const skip = process.platform !== "darwin" && "The recorded Option shortcuts and font metrics are from macOS"
test("Obsidian navigation traces in Chrome", { skip }, async t => {
  const fixtures = async name => JSON.parse(await readFile(new URL("./fixtures/" + name + ".json", import.meta.url), "utf8"))
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { EditorView } from "@codemirror/view"
      import { extensions } from "./demo/extensions.js"
      import { core, setPreviewMode } from "pickaxe-md/core"
      import { codeBlocks } from "pickaxe-md/code"
      window.setup = async ([doc, mode, language = true]) => {
        window.view?.destroy()
        const options = {appearance: "dark"}
        window.view = new EditorView({doc, parent: document.body,
          extensions: language ? extensions(options) : core({...options, features: [codeBlocks]})})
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

  for (const name of ["Navigation", "Wrapped"]) {
    const wrapped = name === "Wrapped"
    const notes = await fixtures(name)
    // 16 px for fold controls and 6 + 2 px of line padding leave a 320 px writing area.
    await page.setViewportSize({ width: wrapped ? 344 : 720, height: 1300 })
    for (const mode of ["live", "source"]) await t.test(name + " " + mode, async t => {
      let count = 0
      for (const fixture of notes) {
        if (!fixture[mode]) continue
        const doc = "x\n\n" + fixture.sample + "\n\ny"
        await page.evaluate(args => setup(args), [doc, mode, fixture.language])
        for (const [key, steps] of Object.entries(traces(fixture, mode, doc.length, wrapped))) {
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
  await t.test("soft boundaries preserve the correct side of hidden markers", async () => {
    await page.setViewportSize({ width: 344, height: 1300 })
    const line = (await fixtures("Wrapped"))[0].sample
    const cases = [
      [40, "**bold words**", 3, "End", 46],
      [40, "**bold words**", 79, "Shift+Home", 46],
      [40, "[[File|Alias]]", 79, "Home", 51],
      [38, "[Link](https://link.test)", 3, "Shift+End", 67],
      [38, "[Link](https://link.test)", 20, "ArrowDown", 86],
      [38, "[Link](https://link.test)", 79, "Shift+ArrowUp", 14],
      [35, "==green==", 45, "Shift+Home", 39],
      [38, "~~strike~~", 3, "End", 50],
    ]
    const paragraphs = cases.map(([at, text, start, key, head]) =>
      [line.slice(0, at) + " " + text + " " + line.slice(at), start, key, head])
    // Width and hit testing both change when just one span on a long
    // mixed-direction line reveals its delimiters.
    const repeated = (text, n = 9) => (text + " ").repeat(n).trimEnd()
    const code = repeated("שלום `שלום` שלום שלום")
    paragraphs.push(
      [repeated("عربي _عربي_ عربي عربي"), 79, "End", 102],
      [repeated("test `test` test test"), 79, "Shift+End", 97],
      [code, 79, "ArrowDown", 120],
      [code, 79, "Shift+ArrowDown", 120],
      [repeated("عربي **كلام** عربي _نص عادي_ كلمة #اللغة هنا", 4), 100, "Shift+End", 145],
      [repeated("שלום `word` עברית [[Note|שם]] #עברית ❤️ مرحبا", 4), 100, "ArrowDown", 146],
    )
    for (const [text, start, key, head] of paragraphs) {
      const doc = "x\n\n" + text + "\n\ny"
      await page.evaluate(args => setup(args), [doc, "live"])
      await page.evaluate(anchor => view.dispatch({ selection: { anchor } }), start)
      await page.keyboard.press(key)
      const actual = await page.evaluate(() => {
        const { anchor, head } = view.state.selection.main
        return [view.state.sliceDoc(), anchor, head]
      })
      assert.deepEqual(actual, [doc, key.startsWith("Shift+") ? start : head, head], text + " " + key)
    }
  })
  assert.deepEqual(errors, [])
})
