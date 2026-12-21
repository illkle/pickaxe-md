import { EditorSelection, Facet, Prec } from "@codemirror/state"
import { EditorView } from "@codemirror/view"

// A browser may keep the plain and HTML formats but discard custom
// Markdown MIME data. The marker lets a second editor recover the source
// verbatim, including unknown markup and line-wise or multi-cursor copies.
export const markdownMarker = "<!-- pickaxe-md markdown -->"
export function hasMarkdownSource(data: DataTransfer) {
  const html = data.getData("text/html")
  return !!data.getData("text/plain") && (html.includes(markdownMarker) || html.includes("<!-- obsidian -->"))
}

export const htmlPaste = Facet.define<(view: EditorView, data: DataTransfer) => string | undefined>()
export const listPaste = Facet.define<(view: EditorView, text: string) => boolean>()

function address(text: string) {
  if (!text || /[ \r\n]/.test(text)) return false
  try {
    const url = new URL(text)
    return !["javascript:", "data:", "vbscript:"].includes(url.protocol)
  } catch {
    return false
  }
}

function linkSelection(view: EditorView, text: string) {
  const { state } = view
  const lines = text.split(/\r\n?|\n/)
  const { ranges } = state.selection
  if (lines.length !== 1 && lines.length !== ranges.length || !lines.every(address) ||
      !ranges.some(r => !r.empty) || ranges.some(r => state.doc.lineAt(r.from).to < r.to)) return false
  let index = 0
  const spec = state.changeByRange(range => {
    const { from, to } = range
    const url = lines[index++] ?? lines[0]
    if (range.empty) return { changes: { from, insert: url }, range: EditorSelection.cursor(from + url.length) }
    const insert = "[" + state.doc.sliceString(from, to) + "](" + url + ")"
    const end = from + insert.length
    return { changes: { from, to, insert }, range: range.head === from ?
      EditorSelection.range(end, from) : EditorSelection.range(from, end) }
  })
  view.dispatch(spec, { userEvent: "input.paste", scrollIntoView: true })
  return true
}

const plain = new WeakSet<EditorView>()
// Converted HTML takes precedence over a clipboard's fallback URL.
export const pasteSupport = Prec.highest(EditorView.domEventHandlers({
  keydown(event, view) {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "v") plain.add(view)
    else plain.delete(view)
    return false
  },
  keyup(_event, view) { plain.delete(view) },
  blur(_event, view) { plain.delete(view) },
  paste(event, view) {
    const data = event.clipboardData
    return !plain.delete(view) && !!data && pasteData(view, data)
  },
}))

// Use the same conversion and URL rules for explicit menu actions and
// native paste events. The caller handles the browser's plain text fallback.
export function pasteData(view: EditorView, data: DataTransfer) {
  if (data.files.length || view.composing || view.state.readOnly) return false
  const text = data.getData("text/plain")
  const list = view.state.facet(listPaste).at(0)
  const markdown = hasMarkdownSource(data) ? undefined
    : data.getData("text/markdown") || view.state.facet(htmlPaste).at(0)?.(view, data)
  if (linkSelection(view, markdown || text)) return true
  if (list?.(view, markdown || text)) return true
  if (!markdown) return false
  view.dispatch(view.state.replaceSelection(markdown), { userEvent: "input.paste", scrollIntoView: true })
  return true
}
