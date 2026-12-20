import { Compartment } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { core, previewMode, setPreviewMode } from "pickaxe-md/core"
import sample from "../test/fixtures/Compare.md"

const get = id => document.getElementById(id)
const settings = new Compartment()
const draftKey = "pickaxe-md:compare"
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
  return core({ mode, appearance: theme, onOpenLink(url) {
    if (/^https?:\/\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer")
  } })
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
