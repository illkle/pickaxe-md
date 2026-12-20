import { syntaxTree } from "@codemirror/language"
import type { SyntaxNode, Tree } from "@lezer/common"
import { htmlPaste, pasteSupport } from "./paste.js"
import { literalRanges } from "./index.js"
import { Prec, type EditorState } from "@codemirror/state"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import createDOMPurify from "dompurify"
import TurndownService from "turndown"
import { previewBlocks } from "./preview-blocks.js"

const tags = "a p div span section article strong b em i u del s mark sub sup small blockquote code pre kbd br hr h1 h2 h3 h4 h5 h6 ul ol li table thead tbody tr td th details summary".split(" ")
function clean(doc: Document, html: string, paste = false) {
  const purifier = createDOMPurify(doc.defaultView!)
  return purifier.sanitize(html, {
    RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS: paste ? [...tags, "img", "input"] : tags,
    ALLOWED_ATTR: paste ? ["href", "src", "alt", "title", "class", "start", "align", "type", "checked"] : [],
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

class InlineHTML extends WidgetType {
  constructor(readonly raw: string) { super() }
  eq(other: InlineHTML) { return this.raw === other.raw }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const box = doc.createElement("span")
    box.className = "cm-lp-html-inline"
    box.tabIndex = -1
    const fragment = clean(doc, this.raw)
    if (fragment?.childNodes.length) box.append(fragment)
    else box.textContent = this.raw
    return box
  }
}

const inlineTags = new Set("a span strong b em i u del s mark sub sup small code kbd br".split(" "))

// Pair Lezer tag tokens within one Markdown container. Nested tags belong
// to the outer fragment. Incomplete and mismatched pairs remain editable.
function inlineSpans(state: EditorState) {
  const result = new Map<number, number>()
  const opens: { start: number, tag: string }[] = []
  let parent: SyntaxNode | null = null
  syntaxTree(state).iterate({ enter(n) {
    if (n.name === "FencedCode" || n.name === "CodeBlock") return false
    if (n.name !== "HTMLTag") return
    const container = n.node.parent
    if (!parent || !container || parent.from !== container.from || parent.to !== container.to) {
      opens.length = 0
      parent = container
    }
    const token = state.doc.sliceString(n.from, n.to)
    const tag = /^<\/?([\w-]+)/.exec(token)?.[1].toLowerCase()
    if (!tag || !inlineTags.has(tag) || token.endsWith("/>")) return
    if (tag === "br") {
      if (!opens.length) result.set(n.from, n.to)
    } else if (token.startsWith("</")) {
      const match = opens.pop()
      if (match?.tag !== tag) opens.length = 0
      else if (!opens.length) result.set(match.start, n.to)
    } else {
      opens.push({ start: n.from, tag })
    }
  } })
  return result
}

/** Render complete host-approved blocks and inline elements with no active attributes. */
export function htmlBlocks(allow: (raw: string) => boolean) {
  const blocks = previewBlocks("HTMLBlock", (node, state, ranges) => {
    if (state.selection.ranges.some(r => r.from <= node.to && r.to >= node.from)) return
    const raw = state.doc.sliceString(node.from, node.to)
    const start = /^<([a-z][\w-]*)\b/i.exec(raw)
    if (!start || !tags.includes(start[1].toLowerCase()) ||
        !new RegExp("</" + start[1] + ">\\s*$", "i").test(raw) || !allow(raw)) return
    ranges.push(Decoration.replace({ widget: new HtmlBlock(raw), renderedLine: true, block: true }).range(node.from, node.to))
  })
  const cache = new WeakMap<Tree, Map<number, number>>()
  const inline = previewBlocks("HTMLTag", (node, state, ranges) => {
    const tree = syntaxTree(state)
    let spans = cache.get(tree)
    if (!spans) cache.set(tree, spans = inlineSpans(state))
    const { from } = node, to = spans.get(from)
    if (to == null) return
    const raw = state.doc.sliceString(from, to)
    const editing = state.selection.ranges.some(r => r.from <= to && r.to >= from)
    const presentation = editing || !allow(raw) ? Decoration.mark({ class: "cm-lp-html-source" }) :
      Decoration.replace({ widget: new InlineHTML(raw) })
    ranges.push(presentation.range(from, to))
  })
  return [blocks, inline, literalRanges.from(inline, value => value.decorations)]
}

function pasteTables(converter: TurndownService) {
  // Turndown visits the cells first. Retain their converted children so
  // escaped pipes, inline formatting and empty cells all survive.
  const cells = new WeakMap<Node, string>()
  converter.addRule("cell", {
    filter: ["th", "td"],
    replacement(text, cell) {
      cells.set(cell, text.trim().replace(/\|/g, "\\|").replace(/\n/g, "<br>"))
      return text
    },
  })
  converter.addRule("pipeTable", {
    filter: "table",
    replacement(content, table) {
      const rows = Array.from((table as HTMLTableElement).rows, row => Array.from(row.cells))
      const first = rows[0]
      if (!first?.length) return content
      const hasHeader = first.every(cell => cell.tagName === "TH") || first[0].parentElement?.parentElement?.tagName === "THEAD"
      const pipe = (values: string[]) => "|" + values.join("|") + "|"
      const result = rows.map(row => pipe(row.map(cell => cells.get(cell) ?? "")))
      if (!hasHeader) result.unshift(pipe(first.map(() => "   ")))
      result.splice(1, 0, pipe(first.map(cell => {
        const align = hasHeader && cell.getAttribute("align")?.toLowerCase()
        return align === "right" ? "--:" : align === "center" ? ":-:" : align === "left" ? ":--" : "---"
      })))
      return "\n\n" + result.join("\n") + "\n\n"
    },
  })
}

export function richPaste() {
  const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "_", hr: "---" })
  pasteTables(converter)
  converter.addRule("strike", { filter: ["del", "s"], replacement: text => "~~" + text + "~~" })
  converter.addRule("highlight", { filter: "mark", replacement: text => "==" + text + "==" })
  converter.addRule("checkbox", {
    filter: "input",
    replacement(_content, node) {
      if (node.getAttribute("type")?.toLowerCase() !== "checkbox" || node.parentElement?.tagName !== "LI") return ""
      return node.hasAttribute("checked") ? "[x] " : "[ ] "
    },
  })
  converter.addRule("compactList", {
    filter: "li",
    replacement(content, node) {
      const parent = node.parentElement
      const prefix = parent?.tagName === "OL" ? (Array.from(parent.children).indexOf(node) + (parent as HTMLOListElement).start) + ". " : "- "
      const text = content.replace(/^\n+|\n+$/g, "").replace(/\n/g, "\n    ")
      return prefix + text + (node.nextSibling ? "\n" : "")
    },
  })
  const dragging = new WeakSet<EditorView>()
  function convert(view: EditorView, data: DataTransfer | null) {
    if (!data || view.state.readOnly || view.composing || data.files.length) return
    const raw = data.getData("text/html")
    if (!raw) return
    const fragment = clean(view.dom.ownerDocument, raw, true)
    return fragment ? converter.turndown(fragment) : undefined
  }
  return [pasteSupport, htmlPaste.of(convert), Prec.highest(EditorView.domEventHandlers({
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
  }))]
}
