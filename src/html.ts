import { Prec } from "@codemirror/state"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import createDOMPurify from "dompurify"
import TurndownService from "turndown"
import { previewBlocks } from "./preview-blocks.js"

const tags = "p div span section article strong b em i u del s mark sub sup small blockquote code pre kbd br hr h1 h2 h3 h4 h5 h6 ul ol li table thead tbody tr td th details summary".split(" ")
function clean(doc: Document, html: string, paste = false) {
  const purifier = createDOMPurify(doc.defaultView!)
  return purifier.sanitize(html, {
    RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS: paste ? [...tags, "a", "img"] : tags,
    ALLOWED_ATTR: paste ? ["href", "src", "alt", "title"] : [],
    ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  })
}

class HtmlBlock extends WidgetType {
  constructor(readonly raw: string) { super() }
  eq(other: HtmlBlock) { return this.raw === other.raw }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const box = doc.createElement("div")
    box.className = "cm-lp-html"
    box.style.marginInline = "6px 2px"
    const fragment = clean(doc, this.raw)
    if (fragment?.childNodes.length) box.append(fragment)
    else box.textContent = this.raw
    box.onclick = event => {
      const selection = doc.getSelection()
      if ((event.target as Element).closest("summary") || (selection && !selection.isCollapsed && box.contains(selection.anchorNode))) return
      const from = view.posAtDOM(box)
      view.dispatch({ selection: { anchor: from, head: from + this.raw.length }, scrollIntoView: true })
      view.focus()
    }
    return box
  }
}

/** Only approved, complete HTML blocks reach the restrictive display allowlist. */
export function htmlBlocks(allow: (raw: string) => boolean) {
  return previewBlocks("HTMLBlock", (node, state, ranges) => {
    if (state.selection.ranges.some(r => r.from <= node.to && r.to >= node.from)) return
    const raw = state.sliceDoc(node.from, node.to)
    const start = /^<([a-z][\w-]*)\b/i.exec(raw)
    if (!start || !tags.includes(start[1].toLowerCase()) ||
        !new RegExp("</" + start[1] + ">\\s*$", "i").test(raw) || !allow(raw)) return
    ranges.push(Decoration.replace({ widget: new HtmlBlock(raw), renderedLine: true, block: true }).range(node.from, node.to))
  })
}

export function richPaste() {
  const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "_" })
  converter.addRule("strike", { filter: ["del", "s"], replacement: text => "~~" + text + "~~" })
  converter.addRule("compactList", {
    filter: "li",
    replacement(content, node) {
      const parent = node.parentElement
      const prefix = parent?.tagName === "OL" ? (Array.from(parent.children).indexOf(node) + 1) + ". " : "- "
      const text = content.replace(/^\n+|\n+$/g, "").replace(/\n/g, "\n" + " ".repeat(prefix.length))
      return prefix + text + (node.nextSibling ? "\n" : "")
    },
  })
  const plain = new WeakSet<EditorView>()
  const dragging = new WeakSet<EditorView>()
  function convert(view: EditorView, data: DataTransfer | null) {
    if (!data || view.state.readOnly || view.composing || data.files.length) return
    const raw = data.getData("text/html")
    if (!raw) return
    const fragment = clean(view.dom.ownerDocument, raw, true)
    return fragment ? converter.turndown(fragment) : undefined
  }
  return Prec.highest(EditorView.domEventHandlers({
    keydown(event, view) {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "v") plain.add(view)
      else plain.delete(view)
      return false
    },
    keyup(_event, view) { plain.delete(view) },
    paste(event, view) {
      if (plain.delete(view)) return false
      const text = convert(view, event.clipboardData)
      if (!text) return false
      view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true })
      return true
    },
    dragstart(_event, view) { dragging.add(view) },
    dragend(_event, view) { dragging.delete(view) },
    drop(event, view) {
      if (event.shiftKey || dragging.has(view)) return false
      const text = convert(view, event.dataTransfer)
      if (!text) return false
      const from = view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
      if (from == null) return false
      view.dispatch({ changes: { from, insert: text }, selection: { anchor: from + view.state.toText(text).length },
        userEvent: "input.drop", scrollIntoView: true })
      return true
    },
  }))
}
