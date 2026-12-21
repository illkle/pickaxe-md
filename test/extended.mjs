import { readFile } from "node:fs/promises"
import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"
import { input } from "./extended/input.mjs"
import { blocks } from "./extended/blocks.mjs"
import { folding } from "./extended/folding.mjs"
import { callouts } from "./extended/callouts.mjs"
import { html } from "./extended/html.mjs"
import { selection } from "./extended/selection.mjs"
import { inline } from "./extended/inline.mjs"
import { code } from "./extended/code.mjs"
import { images } from "./extended/images.mjs"
import { picker } from "./extended/picker.mjs"
import { links } from "./extended/links.mjs"
import { disclosure } from "./extended/disclosure.mjs"
import { clipboard } from "./extended/clipboard.mjs"
import { tables } from "./extended/tables.mjs"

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

  const context = { t, page, mount, read, selected, head, run, cursor, mode, key, get, example, modifier, point }
  await input(context)
  await blocks(context)
  await folding(context)
  await callouts(context)
  await html(context)
  await selection(context)
  await inline(context)
  await code(context)
  await images(context)
  await picker(context)
  await links(context)
  await disclosure(context)
  await clipboard(context)
  await tables(context)

  assert.deepEqual(errors, [])
})
