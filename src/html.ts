import { syntaxTree } from "@codemirror/language"
import { NodeProp, NodeWeakMap, type SyntaxNode, type Tree } from "@lezer/common"
import { htmlPaste, pasteSupport } from "./paste.js"
import { literalRanges, previewMode, previewSelection } from "./index.js"
import { Prec, type Range } from "@codemirror/state"
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view"
import createDOMPurify from "dompurify"
import TurndownService from "turndown"
import { containersChanged, insideContainer, staticBlock } from "./static-block.js"
import { previewBlocks, previewNodes } from "./preview-blocks.js"
import { measuringInline } from "./markers.js"
import { inlineEditor, inlineHTML } from "./inline-editor.js"

const tags = "a p div span section article strong b em i u del s mark sub sup small blockquote code pre kbd br hr h1 h2 h3 h4 h5 h6 ul ol li table thead tbody tr td th details summary".split(" ")
function clean(doc: Document, html: string, paste = false) {
  const purifier = createDOMPurify(doc.defaultView!)
  return purifier.sanitize(html, {
    RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS: paste ? [...tags, "img", "input"] : tags,
    ALLOWED_ATTR: paste ? ["href", "src", "alt", "title", "class", "start", "align", "type", "checked"] : [],
    ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  })
}

class HTMLPreview extends WidgetType {
  constructor(readonly raw: string, readonly block: boolean, readonly nested = false) { super() }
  eq(other: HTMLPreview) { return this.raw === other.raw && this.block === other.block && this.nested === other.nested }
  ignoreEvent(event: Event) {
    // At either boundary the browser places its caret outside the widget.
    // Use CM's drag tracking there so revealing the HTML doesn't reset
    // the anchor. A drag inside the element selects rendered text natively.
    if (this.nested) return event.type !== "contextmenu"
    if (this.block || event.type !== "mousedown") return true
    const mouse = event as MouseEvent
    if (mouse.button || mouse.detail !== 1 || mouse.shiftKey) return true
    const box = (mouse.target as Element).closest(".cm-lp-html-inline")
    const point = box?.ownerDocument.caretPositionFromPoint?.(mouse.clientX, mouse.clientY)
    return !box || !point || box.contains(point.offsetNode)
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument, win = doc.defaultView!
    const box = doc.createElement(this.block ? "div" : "span")
    box.className = this.block ? "cm-lp-html" : "cm-lp-html-inline"
    box.tabIndex = -1
    if (this.block && !this.nested) box.style.marginInline = "6px 2px"
    const fragment = clean(doc, this.raw)
    if (fragment?.childNodes.length) box.append(fragment)
    else box.textContent = this.raw
    if (this.nested) return box

    // A second click or a drag selects rendered text. Give that gesture
    // priority over switching the whole element back to its Markdown.
    box.onclick = event => {
      if (event.detail > 1 || event.shiftKey || event.defaultPrevented || (event.target as Element).closest("summary")) return
      const selection = doc.getSelection()
      if (selection && !selection.isCollapsed && (box.contains(selection.anchorNode) || box.contains(selection.focusNode))) return
      // A click near an edge can put the native caret directly before or
      // after the widget, revealing the source and unmounting it first.
      const from = view.posAtDOM(box), to = from + this.raw.length
      const { doc: source, selection: before } = view.state
      const controller = new win.AbortController()
      const timer = win.setTimeout(() => {
        controller.abort()
        const { state } = view
        if (!view.dom.isConnected || state.doc !== source || previewMode(state) !== "live") return
        const cursor = state.selection.main
        const edge = cursor.empty && (cursor.head === from || cursor.head === to)
        if (!edge && (!box.isConnected || before !== state.selection)) return
        view.focus()
        view.dispatch({ selection: { anchor: to, head: from }, scrollIntoView: true })
      }, 150)
      const cancel = () => { win.clearTimeout(timer); controller.abort() }
      for (const type of ["mousedown", "keydown", "beforeinput", "dragstart"])
        doc.addEventListener(type, cancel, { capture: true, signal: controller.signal })
      win.addEventListener("blur", cancel, { signal: controller.signal })
    }
    return box
  }
}

const inlineTags = new Set("a span strong b em i u del s mark sub sup small code kbd br".split(" "))
const tokens = new NodeWeakMap<{ name: string, close: boolean } | null>()

// Pair Lezer tag tokens within one Markdown container. Nested tags belong
// to the outer fragment. Incomplete and mismatched pairs remain editable.
function inlineSpans(nodes: readonly SyntaxNode[], read: (a: number, b: number) => string,
  pair?: (start: number, close: number, end: number, tag: string) => void) {
  const result = new Map<number, number>()
  const opens: { start: number, tag: string }[] = []
  let parent: SyntaxNode | null = null
  for (const n of nodes) {
    const container = n.parent
    if (!parent || !container || parent.from !== container.from || parent.to !== container.to) {
      opens.length = 0
      parent = container
    }
    let token = tokens.get(n)
    if (token === undefined) {
      const raw = read(n.from, n.to)
      const name = /^<\/?([\w-]+)/.exec(raw)?.[1].toLowerCase()
      token = name && inlineTags.has(name) && !raw.endsWith("/>") ? { name, close: raw.startsWith("</") } : null
      tokens.set(n, token)
    }
    if (!token) continue
    const tag = token.name
    if (tag === "br") {
      if (!opens.length) result.set(n.from, n.to)
    } else if (token.close) {
      const match = opens.pop()
      if (match?.tag !== tag) opens.length = 0
      else {
        pair?.(match.start, n.from, n.to, tag)
        if (!opens.length) result.set(match.start, n.to)
      }
    } else {
      opens.push({ start: n.from, tag })
    }
  }
  return result
}

const htmlTokens = new Map([
  ["StartTag", "bracket"], ["EndTag", "bracket"], ["StartCloseTag", "bracket"], ["SelfClosingEndTag", "bracket"],
  ["TagName", "tag"], ["AttributeName", "attribute"], ["AttributeValue", "value"], ["UnquotedAttributeValue", "value"],
].map(([name, kind]) => [name, Decoration.mark({ class: "cm-lp-html-" + kind })]))

// Markdown already mounts Lezer's HTML tree on tags and blocks. Color
// those source tokens directly without ever assigning markup to innerHTML.
function htmlColors(view: EditorView, tree: Tree) {
  const ranges: Range<Decoration>[] = []
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({ from, to, enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") return false
      if (node.name !== "HTMLTag" && node.name !== "HTMLBlock") return
      const mounted = node.node.tree?.prop(NodeProp.mounted)
      if (!mounted) return
      const base = node.from + (mounted.overlay?.[0]?.from ?? 0)
      mounted.tree.iterate({ from: from - base, to: to - base, enter(token) {
        const style = htmlTokens.get(token.name)
        if (style && token.from < token.to && token.to + base > from && token.from + base < to)
          ranges.push(style.range(token.from + base, token.to + base))
      } })
    } })
  }
  return Decoration.set(ranges, true)
}

const htmlSyntax = ViewPlugin.define(view => {
  let tree = syntaxTree(view.state)
  return {
    decorations: htmlColors(view, tree),
    update(update) {
      const current = syntaxTree(update.state)
      if (tree !== current || update.viewportChanged)
        this.decorations = htmlColors(view, tree = current)
    },
  }
}, { decorations: value => value.decorations })

const htmlTheme = EditorView.baseTheme({
  ".cm-lp-html-bracket": { color: "var(--cm-lp-muted,#888)" },
  ".cm-lp-html-tag": { color: "light-dark(#e93147,#fb464c)" },
  ".cm-lp-html-attribute": { color: "light-dark(#e0ac00,#e0de71)" },
  ".cm-lp-html-value": { color: "light-dark(#08b94e,#44cf6e)" },
  ".cm-lp-html": { display: "flow-root", whiteSpace: "normal" },
  ".cm-lp-callout-block .cm-lp-html > :first-child": { marginBlockStart: "0" },
  ".cm-lp-callout-block .cm-lp-html > :last-child": { marginBlockEnd: "0" },
  ":is(.cm-lp-html,.cm-lp-html-inline) :is(b,strong)": { fontWeight: "600" },
  ":is(.cm-lp-html,.cm-lp-html-inline) a": { color: "var(--cm-lp-accent,#9870ea)", textDecoration: "underline" },
})

/** Render complete host-approved blocks and inline elements with no active attributes. */
export function htmlBlocks(allow: (raw: string) => boolean) {
  function block(raw: string, nested: boolean) {
    const start = /^<([a-z][\w-]*)\b/i.exec(raw)
    if (!start || !tags.includes(start[1].toLowerCase()) ||
        !new RegExp("</" + start[1] + ">\\s*$", "i").test(raw) || !allow(raw)) return
    return new HTMLPreview(raw, true, nested)
  }
  const staticHTML = staticBlock.of((node, text) => {
    if (node.name === "HTMLBlock") return block(text.sliceString(node.from, node.to), true)
  })
  const blocks = previewBlocks("HTMLBlock", (node, state, ranges) => {
    if (insideContainer(state, node) ||
        previewSelection(state).ranges.some(r => r.from <= node.to && r.to >= node.from)) return
    const widget = block(state.doc.sliceString(node.from, node.to), false)
    if (widget) ranges.push(Decoration.replace({ widget, renderedLine: true, block: true }).range(node.from, node.to))
  }, { changed: containersChanged })
  interface Pair { close: number, end: number, tag: string }
  const cache = new WeakMap<Tree, { spans: Map<number, number>, pairs: Map<number, Pair> }>()
  const inline = previewBlocks("HTMLTag", (node, state, ranges) => {
    const tree = syntaxTree(state)
    let index = cache.get(tree)
    if (!index) {
      const pairs = new Map<number, Pair>()
      const spans = inlineSpans(previewNodes(state, "HTMLTag"), (a, b) => state.doc.sliceString(a, b),
        (start, close, end, tag) => pairs.set(start, { close, end, tag }))
      cache.set(tree, index = { spans, pairs })
    }
    const { from } = node, to = index.spans.get(from)
    const nested = insideContainer(state, node)
    // Rendered callouts parse Markdown between inline HTML tags. Use only
    // approved names with no attributes, just like static table cells.
    const pair = nested && index.pairs.get(from)
    if (pair && allow(state.doc.sliceString(from, pair.end))) {
      const hidden = Decoration.replace({})
      ranges.push(hidden.range(from, node.to), hidden.range(pair.close, pair.end))
      if (node.to < pair.close)
        ranges.push(Decoration.mark({ tagName: pair.tag, transparentHTML: true }).range(node.to, pair.close))
      return
    }
    if (to == null) return
    const raw = state.doc.sliceString(from, to)
    const editing = previewMode(state) === "source" ||
      !state.field(measuringInline, false) && previewSelection(state).ranges.some(r => r.from <= to && r.to >= from)
    const presentation = editing || !allow(raw) ? Decoration.mark({ class: "cm-lp-html-source" }) :
      Decoration.replace({ widget: new HTMLPreview(raw, false, nested) })
    ranges.push(presentation.range(from, to))
  }, { source: true, changed: tr => containersChanged(tr) ||
    tr.startState.field(measuringInline, false) !== tr.state.field(measuringInline, false) })
  const extension = [inline, literalRanges.from(inline, value =>
    value.decorations.update({ filter: (_from, _to, mark) => !mark.spec.transparentHTML })), Prec.high(htmlSyntax), htmlTheme]
  return [blocks, staticHTML, extension, inlineHTML.of({
    extension,
    tags(tree, text) {
      const tags = new Map<number, string>()
      const nodes: SyntaxNode[] = []
      tree.iterate({ enter(n) {
        if (n.name === "FencedCode" || n.name === "CodeBlock") return false
        if (n.name === "HTMLTag") nodes.push(n.node)
      } })
      inlineSpans(nodes, (a, b) => text.slice(a,b), (start, close, end, name) => {
        if (allow(text.slice(start, end))) {
          tags.set(start, name)
          tags.set(close, "/" + name)
        }
      })
      return tags
    },
  })]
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
  const drop = Prec.highest(EditorView.domEventHandlers({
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
  return [pasteSupport, htmlPaste.of(convert), drop, inlineEditor.of(() => drop)]
}
