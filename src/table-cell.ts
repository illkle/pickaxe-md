import { nativeSelection } from "./dom-selection.js"
import { parser, type InlineContext } from "@lezer/markdown"
import type { SyntaxNode } from "@lezer/common"
import { EditorView, keymap, type Command, type ViewUpdate } from "@codemirror/view"
import { Compartment, EditorSelection, Prec, Text } from "@codemirror/state"
import { cursorDocEnd, cursorDocStart, cursorPageDown, cursorPageUp, selectDocEnd, selectDocStart,
  selectPageDown, selectPageUp } from "@codemirror/commands"
import { inlineEditor, inlineHTML, parentEditor, type InlineHTML } from "./inline-editor.js"
import { htmlPaste, pasteSupport } from "./paste.js"
import { cellBreaks, type Cell } from "./table-model.js"
import { externalDestination, measuringInline } from "./markers.js"
import { coreSyntax } from "./syntax.js"
import { highlightColor } from "./colors.js"
import { stripFormatting, surround, type FormatCommand } from "./format.js"
import { formatState } from "./format-state.js"
import { visualEdge } from "./direction.js"
import { nodeTarget } from "./menu-target.js"

// In a rendered cell, a longer unmatched run can end with a shorter
// opener. Index matching closing runs once instead of rescanning the
// rest of the cell for each backtick. Active cells use the note grammar.
const codePairs = new WeakMap<InlineContext, Map<number, { from: number, to: number }>>()
function codePair(cx: InlineContext, pos: number) {
  let pairs = codePairs.get(cx)
  if (!pairs) {
    codePairs.set(cx, pairs = new Map())
    const next = new Map<number, { from: number, to: number }>()
    for (const run of Array.from(cx.text.matchAll(/`+/g)).reverse()) {
      const width = run[0].length, from = cx.offset + run.index, to = from + width
      for (let size = 1; size <= width; size++) {
        const close = next.get(size)
        if (close) pairs.set(to - size, close)
      }
      next.set(width, { from, to })
    }
  }
  return pairs.get(pos)
}

// Passive cells render ordinary Markdown pairs. The editing grammar
// becomes active when a cell gets a cursor.
const inlineParser = parser.configure(coreSyntax).configure([{
  remove: ["FormattingRuns", "OpenCode"],
  defineNodes: ["CellLink", "CellFootnote", "CellInlineNote", "CellId"],
  parseInline: [{
    name: "InlineCode",
    parse(cx, ch, pos) {
      if (ch !== 96) return -1
      const end = codePair(cx, pos)
      if (!end) return -1
      return cx.addElement(cx.elt("InlineCode", pos, end.to, [
        cx.elt("CodeMark", pos, pos + end.to - end.from), cx.elt("CodeMark", end.from, end.to),
      ]))
    },
  }, {
    name: "TableInline", before: "Link",
    parse(cx, ch, pos) {
      if (ch === 94) {
        if (cx.char(pos + 1) === 91) {
          const end = cx.text.indexOf("]", pos - cx.offset + 2)
          if (end > pos - cx.offset + 2) return cx.addElement(cx.elt("CellInlineNote", pos, cx.offset + end + 1))
        }
        if (/\s/.test(cx.slice(pos - 1, pos)) && /^\^[\w-]+$/.test(cx.slice(pos, cx.end)))
          return cx.addElement(cx.elt("CellId", pos, cx.end))
      }
      if (ch !== 33 && ch !== 91) return -1
      if (ch === 91 && cx.char(pos + 1) === 94) {
        const note = /^\[\^[^\]\s]+\]/.exec(cx.text.slice(pos - cx.offset))
        if (note) return cx.addElement(cx.elt("CellFootnote", pos, pos + note[0].length))
      }
      const match = /^!?\[\[[^\]\n]+\]\]/.exec(cx.text.slice(pos - cx.offset))
      if (!match) return -1
      return cx.addElement(cx.elt("CellLink", pos, pos + match[0].length))
    },
  }],
}])
const tags: Record<string, string> = { StrongEmphasis: "b", Emphasis: "i", InlineCode: "code",
  Strikethrough: "s", Link: "u", Image: "u", CellLink: "u", Highlight: "mark", Hashtag: "span", Autolink: "u" }

// A rectangular selection shows the formatting of its top-left cell,
// regardless of the drag direction or where it was right-clicked.
export function cellStyles(value: string) {
  const text = "x " + value
  return formatState(inlineParser.parse(text), Text.of(text.split("\n")), EditorSelection.range(2, text.length))
}

// The first non-empty cell determines whether to add or remove a style.
// Apply the same decision to the rest of the selected rectangle.
export function cellFormatter(command: FormatCommand) {
  let clear: boolean | undefined
  return (raw: string) => {
    if (!raw) return raw
    const node = inlineParser.parse("x " + raw).topNode
    const { text, whole } = stripFormatting(node, raw, command, 2)
    clear ??= command === "clearFormatting" || (whole && !command.startsWith("highlight"))
    return clear ? text : surround(text, command)
  }
}

// Store the start of each actionable label in the decoded cell. The
// text can contain entities, hidden comments or generated separators, so
// offsets taken from the rendered text need not match a Markdown offset.
const labelStart = new WeakMap<Element, number>()
const imageEnds = new WeakMap<Node, { from: number, to: number }>()

export function cellTarget(view: EditorView, cell: HTMLElement, event: MouseEvent, value: string) {
  const label = (event.target as Element).closest("u,[data-lp-tag]")
  const offset = label && cell.contains(label) ? labelStart.get(label) : undefined
  if (offset == null) return null
  const text = "x " + value, tree = inlineParser.parse(text)
  const read = (a: number, b: number) => text.slice(a,b)
  for (let node: SyntaxNode | null = tree.resolve(offset + 2, 1); node; node = node.parent) {
    const target = nodeTarget(view.state, node, read, 2)
    if (target) return target
  }
  return null
}

export function measurePoint(cell: HTMLElement, event: MouseEvent) {
  const target = event.target as HTMLElement
  const image = imageEnds.get(target)
  if (image) {
    const rect = target.getBoundingClientRect()
    return event.clientX <= rect.x + rect.width / 2 ? image.from : image.to
  }
  const selection = nativeSelection(cell)
  if (selection?.rangeCount && selection.isCollapsed && cell.contains(selection.anchorNode)) {
    const rect = selection.getRangeAt(0).getClientRects()[0]
    if (rect) return { x: rect.left, y: rect.top + rect.height / 2 }
  }
  return { x: event.clientX, y: event.clientY }
}

export function paint(cell: HTMLElement, raw: string,
  renderImage?: (node: SyntaxNode, raw: string) => HTMLElement | undefined, html?: InlineHTML,
  draggable: readonly ("internal" | "external")[] = []) {
  // A prefix keeps a cell starting with "#" or "-" in an inline parsing context.
  const text = "x " + raw.trim().replace(/\\\|/g, "|")
  const doc = cell.ownerDocument
  const tree = inlineParser.parse(text)
  const approved = html && text.includes("<") ? html.tags(tree, text) : undefined
  let footnote = 0
  // Anchors are visited in document order, including across hidden spans.
  const breaks = cellBreaks(text)
  let next = 0
  function offset(position: number) {
    while (next < breaks.length && breaks[next] + 4 <= position) next++
    return position - 2 - next * 3
  }
  function literal(el: HTMLElement, from: number, to: number, replacement?: string) {
    if (from >= to) return
    el.append(replacement ?? text.slice(from, to))
  }
  function separated(el: HTMLElement, from: number, to: number, delimiter: string, separator: string) {
    let at = from
    for (let i = from; i < to; i++) if (text[i] === delimiter) {
      literal(el, at, i)
      literal(el, i, i + 1, separator)
      at = i + 1
    }
    literal(el, at, to)
  }
  const bare = (node: SyntaxNode) => node.name === "Link" && !node.getChild("URL") &&
    text.slice(node.to - 3, node.to) !== "]()"
  function append(el: HTMLElement, node: SyntaxNode) {
    if (node.name === "Link" || node.name === "Autolink" || node.name === "URL") {
      const url = node.name === "URL" ? node : node.getChild("URL")
      if (url) {
        const raw = text.slice(url.from, url.to)
        const external = externalDestination(raw, node.name === "Link" ? "link" : "auto")
        if (external) {
          el.dataset.lpUrl = external
          el.className = "cm-lp-link"
          el.title = external
        } else if (node.name === "Link" && !/^(?:[\w+.-]+:|\/\/)/.test(raw)) {
          try { el.dataset.lpTarget = decodeURIComponent(raw.replace(/^<|>$/g, "")) } catch { /* malformed URL */ }
          el.className = "cm-lp-internal"
        }
      }
      if (node.name !== "Link" && url) return literal(el, url.from, url.to)
    }
    if (node.name === "CellLink") {
      const start = node.from + (text[node.from] === "!" ? 3 : 2)
      const [path, label] = text.slice(start, node.to - 2).split("|")
      if (text[node.from] !== "!") {
        if (path) el.dataset.lpTarget = path
        el.className = "cm-lp-internal"
      }
      if (label != null && text[node.from] !== "!") separated(el, start + path.length + 1, node.to - 2, "|", "\\|")
      else if (label && !/^\d+(x\d+)?$/.test(label)) literal(el, start + path.length + 1, node.to - 2)
      else separated(el, start + Number(path.startsWith("#")), start + path.length, "#", " > ")
      return
    }
    if (node.name === "InlineCode") {
      let start = node.firstChild!.to, end = node.lastChild!.from
      // Strip one padding space on either side, leaving all-space code intact.
      if (text[start] === " " && text[end - 1] === " " && /[^ ]/.test(text.slice(start, end))) {
        start++
        end--
      }
      separated(el, start, end, "|", "\\|")
      return
    }
    let pos = Math.max(2, node.from)
    if (node.name === "Highlight") {
      const color = highlightColor(text.slice(node.from + 2, node.from + 4))
      el.style.backgroundColor = color.background
      el.style.color = "inherit"
      if (color.symbol) pos += 4
    }
    if (node.name === "Hashtag") {
      el.className = "cm-lp-tag"
      el.dataset.lpTag = text.slice(node.from + 1, node.to)
    }
    const brackets = bare(node)
    for (let child = node.firstChild; child; child = child.nextSibling) {
      literal(el, pos, child.from)
      if (!brackets && (node.name === "Link" || node.name === "Image") && child.name === "LinkMark" &&
        text[child.from] === "]") return
      const standalone = child.name === "URL" && !["Link", "Image", "Autolink"].includes(node.name)
      const tag = standalone && externalDestination(text.slice(child.from, child.to), "auto") ?
        "u" : bare(child) ? null : tags[child.name]
      const paired = approved?.get(child.from)
      if (paired && child.name === "HTMLTag") {
        if (paired[0] === "/") el = el.parentElement!
        else {
          const element = doc.createElement(paired)
          if (paired === "code") element.className = "cm-lp-code"
          el.append(element)
          if (paired !== "hr" && paired !== "wbr") el = element
        }
      } else if (child.name === "HTMLTag" && /^<br(?=[\s/>])/i.test(text.slice(child.from, child.to))) {
        el.append(doc.createElement("br"))
      } else if (standalone && !tag) {
        literal(el, child.from, child.to)
      } else if (child.name === "CellFootnote" || child.name === "CellInlineNote") {
        if (child.name === "CellFootnote") literal(el, child.from + 2, child.to - 1)
        else {
          const note = doc.createElement("sup")
          const link = doc.createElement("a")
          link.className = "cm-lp-cell-note"
          literal(link, child.from, child.to, "[" + ++footnote + "]")
          note.append(link)
          el.append(note)
        }
      } else if (child.name === "InlineComment" || child.name === "CellId") {
        if (child.name === "InlineComment" && text.indexOf("%%", child.from + 2) < 0)
          literal(el, child.from, child.to)
      } else if (child.name === "Entity") {
        const entity = text.slice(child.from, child.to)
        if (/^&(?:[a-z][a-z0-9]{1,32}|#\d{1,8}|#x[\da-f]{1,6});$/i.test(entity)) {
          // Decode only the single entity token. No element or attribute
          // can be introduced into the host DOM by its value.
          const decoder = doc.createElement("textarea")
          decoder.innerHTML = entity
          literal(el, child.from, child.to, decoder.value)
        } else literal(el, child.from, child.to)
      } else if (child.name === "OpenMark" || child.name === "LinkMark" && brackets) {
        literal(el, child.from, child.to)
      } else if (tag) {
        if (renderImage && (child.name === "Image" || child.name === "CellLink" && text[child.from] === "!")) {
          const image = renderImage(child, text.slice(child.from, child.to))
          if (image) {
            imageEnds.set(image, { from: offset(child.from), to: offset(child.to) })
            el.append(image)
            pos = child.to
            continue
          }
        }
        const part = doc.createElement(tag)
        if (tag === "u" || child.name === "Hashtag") labelStart.set(part, offset(child.from))
        if (child.name === "InlineCode") part.className = "cm-lp-code"
        append(part, child)
        if (part.dataset.lpUrl && draggable.includes("external")) {
          part.draggable = true
          part.dataset.lpDragLabel = ""
        }
        if (part.dataset.lpTarget && (draggable.includes("internal") || part.dataset.lpTarget.startsWith("#")))
          part.draggable = true
        el.append(part)
      } else if (child.name === "Escape") literal(el, child.from + 1, child.to)
      else if (!/Mark$|^(URL|LinkTitle)$/.test(child.name)) append(el, child)
      pos = Math.max(pos, child.to)
    }
    literal(el, pos, node.to)
  }
  const content = doc.createElement("div")
  content.className = "cm-lp-cell-text"
  append(content, tree.topNode)
  cell.append(content)
}

interface Point { x: number, y: number }
export type Placement = number | "all" | "lastLine" | (Point & { end?: Point, ordered?: boolean })

export function place(editor: EditorView, placement: Placement) {
  const size = editor.state.doc.length
  const point = typeof placement === "object" ? placement : null
  const head = typeof placement === "object" ? editor.posAtCoords(placement.end ?? placement, false)
    : placement === "all" ? size
    : placement === "lastLine" ? visualEdge(editor, EditorSelection.cursor(size), false).from
    : Math.min(size, placement)
  const anchor = point?.end ? editor.posAtCoords(point, false) : placement === "all" ? 0 : head
  editor.dispatch({ selection: point?.ordered && anchor > head ? { anchor: head, head: anchor } : { anchor, head } })
  editor.focus()
}

export const selectionLock = new Compartment()

export function startEditing(parent: EditorView, cell: HTMLElement, pos: Cell, text: string, measure: boolean,
  onKey: (event: KeyboardEvent, view: EditorView) => boolean, onUpdate: (update: ViewUpdate) => void) {
  if (measure) {
    // Match the static grid until the first hit test. Revealing source
    // can otherwise widen a column and move the cell under the pointer.
    const { width, height } = cell.getBoundingClientRect()
    cell.style.width = width + "px"
    cell.style.height = height + "px"
    cell.ownerDocument.defaultView!.setTimeout(() => { cell.style.width = cell.style.height = "" })
  }
  // Row and column grips live on the edge cells for their whole lifetime.
  cell.querySelector(":scope > .cm-lp-cell-text")?.remove()
  // Page and document shortcuts operate on the note. The parent already
  // holds the mapped cell selection, including its original direction.
  const outer = (command: Command): Command => view => {
    // Paging first collapses a cell's text selection in the requested direction.
    if ((command === cursorPageUp || command === cursorPageDown) && !view.state.selection.main.empty)
      return command(view)
    parent.focus()
    command(parent)
    return true
  }
  const editor = new EditorView({
    parent: cell, doc: text,
    extensions: [
      selectionLock.of([]),
      Prec.highest(EditorView.domEventHandlers({ keydown: onKey })),
      Prec.highest(keymap.of([
        { key: "PageUp", run: outer(cursorPageUp), shift: outer(selectPageUp) },
        { key: "PageDown", run: outer(cursorPageDown), shift: outer(selectPageDown) },
        { key: "Mod-Home", run: outer(cursorDocStart), shift: outer(selectDocStart) },
        { key: "Mod-End", run: outer(cursorDocEnd), shift: outer(selectDocEnd) },
        { mac: "Cmd-ArrowUp", run: outer(cursorDocStart), shift: outer(selectDocStart) },
        { mac: "Cmd-ArrowDown", run: outer(cursorDocEnd), shift: outer(selectDocEnd) },
        { mac: "Ctrl-ArrowUp", run: outer(cursorPageUp), shift: outer(selectPageUp) },
        { mac: "Ctrl-ArrowDown", run: outer(cursorPageDown), shift: outer(selectPageDown) },
      ])),
      EditorView.contentAttributes.of({ "aria-label": "Row " + (pos.row + 1) + ", column " + (pos.col + 1) }),
      EditorView.editorAttributes.of({ class: "cm-lp-cell-editor" }),
      EditorView.lineWrapping, pasteSupport, parentEditor.of(parent), measure ? measuringInline : [],
      parent.state.facet(htmlPaste).map(convert => htmlPaste.of(convert)),
      parent.state.facet(inlineEditor).map(make => make()),
      parent.state.facet(inlineEditor).length ? parent.state.facet(inlineHTML).map(provider => provider.extension) : [],
      EditorView.updateListener.of(onUpdate),
    ],
  })
  return editor
}

export const cellTheme = EditorView.baseTheme({
  ".cm-lp-table .cm-lp-cell-editor": { height: "auto", outline: "none", textAlign: "inherit", font: "inherit", userSelect: "text" },
  ".cm-lp-cell-editor > .cm-scroller": { overflow: "visible", font: "inherit", letterSpacing: "inherit", textAlign: "inherit" },
  ".cm-lp-cell-editor .cm-content": { padding: "0", margin: "0", maxWidth: "none", minWidth: "100%", width: "auto", wordBreak: "normal", overflowWrap: "normal", font: "inherit", caretColor: "currentColor" },
  ".cm-lp-cell-editor .cm-line": { padding: "0" },
  ".cm-lp-table .cm-lp-cell-editor.cm-focused": { outline: "none" },
})
