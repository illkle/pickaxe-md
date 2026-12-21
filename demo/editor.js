import illustration from "../test/fixtures/sample.svg"
import { syntaxTree } from "@codemirror/language"
import { findReference, internalLinks, parseReference } from "pickaxe-md/internal"
import { Compartment, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { core, previewMode, setPreviewMode } from "pickaxe-md/core"
import { extensions } from "./extensions.js"
import { foldAll, unfoldAll } from "pickaxe-md/folding"
import { insertTable } from "pickaxe-md/tables"
import { insertCallout } from "pickaxe-md/callouts"
import folding from "../test/fixtures/Folding.md"
import extended from "../test/fixtures/Extended.md"
import compare from "../test/fixtures/Compare.md"

const get = id => document.getElementById(id)
const settings = new Compartment()
const [fileName, ...fragments] = location.hash.slice(1).split("#")
const notes = new Map([["compare", compare], ["extended", extended], ["folding", folding]])
const note = notes.has(fileName) ? fileName : "compare"
const sample = notes.get(note)
const draftKey = "pickaxe-md:" + note
get("note").value = note
get("note").onchange = () => { location.hash = get("note").value }
window.addEventListener("hashchange", () => location.reload())
const status = get("status")
let theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
let doc = sample
try {
  doc = localStorage.getItem(draftKey) ?? sample
  status.textContent = "Черновик в этом браузере"
} catch {
  status.textContent = "Без сохранения"
}
document.documentElement.style.colorScheme = theme

function targetState(path) {
  const file = path.replace(/\.md$/i, "").toLowerCase() || note
  if (file === note) return view.state
  if (!notes.has(file)) return
  let doc = notes.get(file)
  try { doc = localStorage.getItem("pickaxe-md:" + file) ?? doc } catch {}
  return EditorState.create({ doc, extensions: core({ features: [internalLinks()] }) })
}

const names = ["Compare", "Extended", "Folding"]

function suggest(query) {
  if (query.includes("|")) return []
  const separator = query.search(/[#^]/)
  if (separator < 0) return names.filter(name => name.toLowerCase().includes(query.toLowerCase())).map(target => ({ target }))
  const global = /^(##|\^\^)/.test(query), block = /^(?:#?\^|\^\^)/.test(query.slice(separator))
  const paths = global ? names : [query.slice(0, separator)]
  const parts = query.slice(global ? 2 : separator + 1).replace(/^\^/, "").split("#")
  const filter = parts.pop().toLowerCase()
  const choices = []
  for (const path of paths) {
    const state = targetState(path)
    if (!state) continue
    const stack = []
    syntaxTree(state).iterate({ enter(n) {
      if (["FencedCode", "CodeBlock", "BlockComment"].includes(n.name)) return false
      const heading = /^(ATX|Setext)Heading(\d)$/.exec(n.name)
      if (block ? n.name !== "BlockId" : !heading) return
      const line = state.doc.lineAt(n.from).text
      const name = block ? state.sliceDoc(n.from, n.to) : line.replace(/^\s*#+\s+|\s+#+\s*$/g, "").trim()
      if (heading) while (stack.length && stack.at(-1).level >= heading[2]) stack.pop()
      const inside = parts.every((part, i) => part === stack[stack.length - parts.length + i]?.name)
      const displayLabel = block ? line : name
      if (inside && displayLabel.toLowerCase().includes(filter))
        choices.push({ target: [path, ...parts, name].join("#"), displayLabel, detail: global ? path : block ? name.slice(1) : "H" + heading[2] })
      if (heading) stack.push({ name, level: heading[2] })
    } })
  }
  return choices
}

function suggestTags(query) {
  const tags = new Set()
  for (const path of names) {
    const state = targetState(path)
    syntaxTree(state).iterate({ enter(n) {
      if (n.name === "BlockComment" || n.name === "InlineComment") return false
      if (n.name !== "Hashtag" || state === view.state && n.to === state.selection.main.head) return
      const name = state.sliceDoc(n.from + 1, n.to)
      if (name.toLowerCase().includes(query.toLowerCase())) tags.add(name)
    } })
  }
  return [...tags].sort()
}

function jump(ref) {
  const anchor = findReference(view.state, ref)
  if (anchor == null) { status.textContent = "Фрагмент не найден"; return }
  view.dispatch({ selection: { anchor }, scrollIntoView: true })
  view.focus()
}

function options(mode) {
  return extensions({ mode, appearance: theme, onOpenLink(url) {
    if (/^https?:\/\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer")
  } }, {
    open(ref) {
      const file = ref.path.replace(/\.md$/i, "").toLowerCase() || note
      if (file === note) return jump(ref)
      if (!notes.has(file)) { status.textContent = "Нет такой заметки в демо"; return }
      const parts = [...ref.headings]
      if (ref.block) parts.push("^" + ref.block)
      location.hash = [file, ...parts.map(encodeURIComponent)].join("#")
    },
    dropText({ path, headings, block }) {
      if (!targetState(path)) return
      const target = [path, ...headings, ...(block ? ["^" + block] : [])].join("#")
      return "[[" + target + "]]"
    },
    suggest, suggestTags,
    preview(ref) {
      const state = targetState(ref.path)
      if (!state) return
      const pos = findReference(state, ref)
      if (pos == null) return
      const start = state.doc.lineAt(pos).from
      return state.sliceDoc(start, start + 250)
    },
    image(path) {
      if (path === "sample.svg") return "data:image/svg+xml," + encodeURIComponent(illustration)
    },
  }, { formatting: "obsidian" })
}
function update(state) {
  for (const id of ["live", "source"]) get(id).setAttribute("aria-pressed", String(previewMode(state) === id))
  document.querySelector("output").value = "Строки · " + state.doc.lines
}
const view = new EditorView({
  doc, parent: document.querySelector("main"),
  extensions: [settings.of(options()), EditorView.updateListener.of(change => {
    update(change.state)
    if (!change.docChanged) return
    try {
      localStorage.setItem(draftKey, change.state.sliceDoc())
      status.textContent = "Сохранено в этом браузере"
    } catch {
      status.textContent = "Без сохранения"
    }
  })],
})
update(view.state)
if (fragments.length) {
  try { jump(parseReference("#" + fragments.map(decodeURIComponent).join("#"))) }
  catch { status.textContent = "Некорректная ссылка" }
}
for (const mode of ["live", "source"]) get(mode).onclick = () => {
  view.dispatch({ effects: setPreviewMode.of(mode) })
  view.focus()
}
get("theme").onclick = () => {
  theme = theme === "dark" ? "light" : "dark"
  document.documentElement.style.colorScheme = theme
  view.dispatch({ effects: settings.reconfigure(options(previewMode(view.state))) })
  view.focus()
}
get("reset").onclick = () => {
  if (view.state.sliceDoc() === sample || !confirm("Заменить текущий черновик исходным примером?")) return
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: sample }, selection: { anchor: 0 }, scrollIntoView: true })
  view.focus()
}

const commands = note === "folding" ? [["fold", foldAll], ["unfold", unfoldAll]] : [["table", insertTable], ["callout", insertCallout]]
get("table").hidden = get("callout").hidden = note === "folding"
for (const [id, command] of commands) {
  get(id).hidden = false
  get(id).onclick = () => { view.focus(); command(view) }
}
