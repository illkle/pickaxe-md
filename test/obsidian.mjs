// Optional, local-only differential test. Nothing from the installed application
// is written to disk, bundled into the package or needed by CI.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"

async function installedRenderer() {
  const path = process.env.OBSIDIAN_ASAR ?? "/Applications/Obsidian.app/Contents/Resources/obsidian.asar"
  const archive = await readFile(path)
  const index = JSON.parse(archive.toString("utf8", 16, 16 + archive.readUInt32LE(12)))
  function entry(name) {
    const file = name.split("/").reduce((dir, key) => dir.files[key], index)
    const start = 8 + archive.readUInt32LE(4) + Number(file.offset)
    const data = archive.subarray(start, start + file.size)
    return name.endsWith(".woff2") ? data : data.toString("utf8")
  }
  const { version } = JSON.parse(entry("package.json"))
  assert.equal(version, "1.15.1", "This local test adapter requires the Obsidian 1.15.1 renderer")
  return entry
}

async function setupReference(page, entry) {
  for (const [, file] of entry("index.html").matchAll(/<script[^>]+src="([^"]+)"/g))
    await page.addScriptTag({ content: entry(file) })
  await page.addScriptTag({ content: entry("lib/codemirror/modes.min.js") })
  await page.addStyleTag({ content: entry("app.css") })
  // Replace application startup in memory with a handle to the editor class.
  const source = entry("app.js"), startup = /yle\(\);\}\)\(\);\s*$/
  assert.ok(startup.test(source), "Unknown Obsidian renderer layout")
  await page.addScriptTag({ content: source.replace(startup, "window.ref={rw,S};})();") })
  await page.evaluate(() => {
    const noop = () => {}
    const config = { livePreview: true, tabSize: 4, useTab: true, foldHeading: true, foldIndent: true,
      showLineNumber: false, autoPairBrackets: true, autoPairMarkdown: true, smartIndentList: true }
    const app = {
      vault: { getConfig: key => config[key], on: noop },
      workspace: { on: () => ({ e: { offref: noop } }), offref: noop, editorExtensions: [],
        editorSuggest: { isShowingSuggestion: () => false, trigger: noop, close: noop, reposition: noop }, trigger: noop },
      keymap: { pushScope: noop, popScope: noop },
      internalPlugins: { getEnabledPluginById: () => null },
      metadataCache: { getFileCache: () => null },
      isVimEnabled: () => false,
    }
    const owner = { app, file: null, saveImmediately: noop, syncScroll: noop }
    ref.S.isDesktop = true
    ref.S.hasPhysicalKeyboard = true
    window.app = app
    window.ed = new ref.rw(app, document.querySelector("#mount"), owner)
    owner.editor = ed.editor
    app.workspace.activeEditor = owner
    window.view = ed.cm
    window.reset = ([doc, mode]) => {
      ed.set(doc, true)
      if (ed.sourceMode !== (mode === "source")) ed.toggleSource()
      view.focus()
    }
  })
}

async function setupLibrary(page) {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { EditorView } from "@codemirror/view"
      import { extensions } from "./demo/extensions.js"
      import { setPreviewMode } from "pickaxe-md/core"
      window.reset = ([doc, mode]) => {
        window.view?.destroy()
        window.view = new EditorView({ doc, parent: document.querySelector("#mount"),
          extensions: extensions({ appearance: "dark" }) })
        if (mode === "source") view.dispatch({ effects: setPreviewMode.of(mode) })
        view.focus()
      }
    ` },
    bundle: true, write: false,
  })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
}

const repeat = (key, n) => Array(n).fill(key)
const scenarios = [
  ["", ["#", "Space", "a", "b", "ArrowLeft", "Shift+ArrowLeft", "x", "Enter", "y", "Backspace"]],
  ["# A **bold** and _em_", [...repeat("ArrowRight", 15), ...repeat("Shift+ArrowLeft", 12), "ArrowRight"]],
  ["**one** and [two](url) with `code`", [...repeat("Control+ArrowRight", 12), ...repeat("Control+Shift+ArrowLeft", 12)]],
  ["- [ ] task", [...repeat("ArrowRight", 10), "Enter", "a", "Tab", "Shift+Tab", "Backspace", "Enter"]],
  ["> quote\n\nnext", ["ArrowDown", "ArrowDown", "Shift+ArrowUp", "Shift+ArrowUp", "ArrowRight"]],
]

test("live comparison with the installed Obsidian 1.15.1 renderer", async t => {
  const entry = await installedRenderer()
  const browser = await chromium.launch({ channel: "chrome", headless: true })
  t.after(() => browser.close())
  const errors = []
  async function isolatedPage() {
    const context = await browser.newContext({ viewport: { width: 720, height: 1300 },
      serviceWorkers: "block", acceptDownloads: false })
    const url = "https://pickaxe-test.invalid/"
    await context.route("**/*", route => route.request().url() === url ? route.fulfill({
      contentType: "text/html",
      body: '<!DOCTYPE html><body class="theme-dark mod-macos"><div id="mount" style="width:720px;height:1200px"></div></body>',
    }) : route.abort())
    for (const font of ["public/InterVariable.woff2", "public/InterVariable-Italic.woff2"])
      await context.route(url + font, route => route.fulfill({ contentType: "font/woff2", body: entry(font) }))
    const page = await context.newPage()
    page.on("pageerror", error => errors.push(error.message))
    page.on("console", event => {
      if (event.type() === "error") errors.push(event.text())
    })
    await page.goto(url)
    await context.setOffline(true)
    return page
  }
  const reference = await isolatedPage(), library = await isolatedPage()
  await setupReference(reference, entry)
  await setupLibrary(library)
  const pages = [reference, library]
  let steps = 0
  for (const mode of ["live", "source"]) for (const [doc, keys] of scenarios) {
    await Promise.all(pages.map(page => page.evaluate(async args => {
      window.reset(args)
      view.dispatch({ selection: { anchor: 0 } })
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, [doc, mode])))
    for (const [i, key] of keys.entries()) {
      const [expected, actual] = await Promise.all(pages.map(async page => {
        await page.keyboard.press(key)
        return page.evaluate(() => [view.state.sliceDoc(), view.state.selection.mainIndex,
          view.state.selection.ranges.map(r => [r.anchor, r.head])])
      }))
      assert.deepEqual(actual, expected, JSON.stringify({ mode, doc, step: i + 1, key }))
      steps++
    }
  }
  t.diagnostic(steps + " keystrokes compared against the local renderer")
  assert.deepEqual(errors, [])
})
