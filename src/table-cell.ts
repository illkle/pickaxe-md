import { parser } from "@lezer/markdown"
import type { SyntaxNode } from "@lezer/common"
import { EditorView, keymap, type Command, type ViewUpdate } from "@codemirror/view"
import { EditorSelection, Prec } from "@codemirror/state"
import { cursorDocEnd, cursorDocStart, cursorPageDown, cursorPageUp, selectDocEnd, selectDocStart,
  selectPageDown, selectPageUp } from "@codemirror/commands"
import { inlineEditor, parentEditor } from "./inline-editor.js"
import { htmlPaste, pasteSupport } from "./paste.js"
import type { Cell } from "./table-model.js"
import { externalDestination } from "./markers.js"
import { coreSyntax } from "./syntax.js"
import { highlightColor } from "./colors.js"
import { stripFormatting, surround, type FormatCommand } from "./format.js"
import { nodeTarget } from "./menu-target.js"

const inlineParser = parser.configure([coreSyntax, {
  defineNodes: ["CellLink"],
  parseInline: [{
    name: "TableInline", before: "Link",
    parse(cx, ch, pos) {
      if (ch !== 33 && ch !== 91) return -1
      const match = /^!?\[\[[^\]\n]+\]\]/.exec(cx.text.slice(pos - cx.offset))
      if (!match) return -1
      return cx.addElement(cx.elt("CellLink", pos, pos + match[0].length))
    },
  }],
}])
const tags: Record<string, string> = { StrongEmphasis: "b", Emphasis: "i", InlineCode: "code",
  Strikethrough: "s", Link: "u", Image: "u", CellLink: "u", Highlight: "mark", InlineComment: "span", Hashtag: "span", Autolink: "u" }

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

// Offsets in the editable cell, before the parser's two-character prefix.
const offsets = new WeakMap<Node, number>()
const imageEnds = new WeakMap<Node, { from: number, to: number }>()

// Inspect the displayed inline span without mounting a cell editor. The
// saved text offsets already include Markdown delimiters and decoded breaks.
export function cellTarget(view: EditorView, cell: HTMLElement, event: MouseEvent, value: string) {
  const label = (event.target as Element).closest("u,[data-lp-tag]")
  if (!label || !cell.contains(label)) return null
  const offset = renderedOffset(cell, event.clientX, event.clientY) ?? (label.firstChild && offsets.get(label.firstChild))
  if (offset == null) return null
  const text = "x " + value, tree = inlineParser.parse(text)
  const read = (a: number, b: number) => text.slice(a,b)
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = tree.resolve(offset + 2, side); node; node = node.parent) {
      const target = nodeTarget(view.state, node, read, 2)
      if (target) return target
    }
  }
  return null
}

export function renderedOffset(cell: HTMLElement, x: number, y: number) {
  const rect = cell.getBoundingClientRect()
  if (y < rect.top || y >= rect.bottom) return
  const pos = cell.ownerDocument.caretPositionFromPoint?.(Math.max(rect.left + 2, Math.min(rect.right - 2, x)), y)
  const offset = pos && offsets.get(pos.offsetNode)
  if (pos && offset != null && cell.contains(pos.offsetNode)) return offset + pos.offset
}

export function caretAt(cell: HTMLElement, event: MouseEvent) {
  const target = event.target as HTMLElement
  const image = imageEnds.get(target)
  if (image) {
    const rect = target.getBoundingClientRect()
    return event.clientX <= rect.x + rect.width / 2 ? image.from : image.to
  }
  const at = renderedOffset(cell, event.clientX, event.clientY)
  if (at != null) return at
  const rect = cell.getBoundingClientRect()
  return event.clientX < rect.left + rect.width / 2 ? 0 : Infinity
}

export function paint(cell: HTMLElement, raw: string,
  renderImage?: (node: SyntaxNode, raw: string) => HTMLElement | undefined) {
  // A prefix keeps a cell starting with "#" or "-" in an inline parsing context.
  const text = "x " + raw.trim().replace(/\\\|/g, "|")
  const doc = cell.ownerDocument
  cell.replaceChildren()
  let removed = 2
  function literal(el: HTMLElement, from: number, to: number) {
    if (from >= to) return
    const node = doc.createTextNode(text.slice(from, to))
    offsets.set(node, from - removed)
    el.append(node)
  }
  function append(el: HTMLElement, node: SyntaxNode) {
    if (node.name === "Link" || node.name === "Autolink" || node.name === "URL") {
      const url = node.name === "URL" ? node : node.getChild("URL")
      if (url) {
        const raw = text.slice(url.from, url.to)
        const external = externalDestination(raw, node.name !== "Link")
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
        el.dataset.lpTarget = path
        el.className = "cm-lp-internal"
      }
      if (label && !/^\d+(x\d+)?$/.test(label)) literal(el, start + path.length + 1, node.to - 2)
      else literal(el, start, start + path.length)
      return
    }
    let pos = Math.max(2, node.from)
    if (node.name === "Highlight") {
      const color = highlightColor(text.slice(node.from + 2, node.from + 4))
      el.style.backgroundColor = color.background
      el.style.color = "inherit"
      if (color.symbol) pos += 4
    }
    if (node.name === "InlineComment") el.className = "cm-lp-comment"
    if (node.name === "Hashtag") {
      el.className = "cm-lp-tag"
      el.dataset.lpTag = text.slice(node.from + 1, node.to)
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      literal(el, pos, child.from)
      const tag = child.name === "URL" && !["Link", "Image", "Autolink"].includes(node.name) ? "u" : tags[child.name]
      if (child.name === "HTMLTag" && /^<br\s*\/?>$/i.test(text.slice(child.from, child.to))) {
        el.append(doc.createElement("br"))
        removed += child.to - child.from - 1
      } else if (tag) {
        if (renderImage && (child.name === "Image" || child.name === "CellLink" && text[child.from] === "!")) {
          const image = renderImage(child, text.slice(child.from, child.to))
          if (image) {
            imageEnds.set(image, { from: child.from - removed, to: child.to - removed })
            el.append(image)
            pos = child.to
            continue
          }
        }
        const part = doc.createElement(tag)
        append(part, child)
        el.append(part)
      } else if (child.name === "Escape") literal(el, child.from + 1, child.to)
      else if (!/Mark$|^(URL|LinkTitle)$/.test(child.name)) append(el, child)
      pos = Math.max(pos, child.to)
    }
    literal(el, pos, node.to)
  }
  const content = doc.createElement("div")
  content.className = "cm-lp-cell-text"
  append(content, inlineParser.parse(text).topNode)
  cell.append(content)
}

export type Placement = number | "all" | "lastLine"

export function place(editor: EditorView, placement: Placement) {
  const size = editor.state.doc.length
  const head = placement === "all" ? size : placement === "lastLine"
    ? editor.moveToLineBoundary(EditorSelection.cursor(size), false, true).from
    : Math.min(size, placement)
  editor.dispatch({ selection: { anchor: placement === "all" ? 0 : head, head } })
  editor.focus()
}

export function startEditing(parent: EditorView, cell: HTMLElement, pos: Cell, text: string,
  onKey: (event: KeyboardEvent, view: EditorView) => boolean, onUpdate: (update: ViewUpdate) => void) {
  const style = cell.ownerDocument.defaultView!.getComputedStyle(cell)
  const width = Math.max(1, cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
  cell.replaceChildren()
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
      EditorView.lineWrapping, pasteSupport, parentEditor.of(parent),
      parent.state.facet(htmlPaste).map(convert => htmlPaste.of(convert)),
      parent.state.facet(inlineEditor).map(make => make()),
      EditorView.updateListener.of(onUpdate),
    ],
  })
  editor.dom.style.minWidth = width + "px"
  return editor
}

export const cellTheme = EditorView.baseTheme({
  ".cm-lp-table .cm-lp-cell-editor": { height: "auto", outline: "none", textAlign: "inherit", font: "inherit", userSelect: "text" },
  ".cm-lp-cell-editor > .cm-scroller": { overflow: "visible", font: "inherit", letterSpacing: "inherit", textAlign: "inherit" },
  ".cm-lp-cell-editor .cm-content": { padding: "0", margin: "0", maxWidth: "none", minWidth: "100%", font: "inherit", caretColor: "currentColor" },
  ".cm-lp-cell-editor .cm-line": { padding: "0" },
  ".cm-lp-table .cm-lp-cell-editor.cm-focused": { outline: "none" },
})
