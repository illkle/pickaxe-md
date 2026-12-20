import illustration from "../test/fixtures/sample.svg"
import { Compartment } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { previewMode, setPreviewMode } from "pickaxe-md/core"
import { extensions } from "./extensions.js"
import { insertTable } from "pickaxe-md/tables"
import { insertCallout } from "pickaxe-md/callouts"
import extended from "../test/fixtures/Extended.md"
import compare from "../test/fixtures/Compare.md"

const get = id => document.getElementById(id)
const settings = new Compartment()
const note = location.hash === "#extended" ? "extended" : "compare"
const sample = note === "extended" ? extended : compare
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

function options(mode) {
  return extensions({ mode, appearance: theme, onOpenLink(url) {
    if (/^https?:\/\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer")
  } }, {
    open({ path }) {
      const file = path.replace(/\.md$/, "").toLowerCase()
      if (file === "extended" || file === "compare") location.hash = file
      else status.textContent = "Нет такой заметки в демо"
    },
    suggest(query) {
      const links = ["Compare", "Extended", "#Editing", "#^line", "Extended#Editing", "Extended#^line"]
      return links.filter(value => value.toLowerCase().includes(query.toLowerCase())).map(target => ({ target }))
    },
    preview({ path }) {
      const file = path.replace(/\.md$/, "").toLowerCase() || note
      const original = { compare, extended }[file]
      if (typeof original === "string") return (localStorage.getItem("pickaxe-md:" + file) ?? original).slice(0, 250)
    },
    image(path) {
      if (path === "sample.svg") return "data:image/svg+xml," + encodeURIComponent(illustration)
    },
  })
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

for (const [id, command] of [["table", insertTable], ["callout", insertCallout]]) {
  get(id).onclick = () => { command(view); view.focus() }
}
