import { parser, Strikethrough } from "@lezer/markdown"
import type { SyntaxNode } from "@lezer/common"
import { EditorView, type ViewUpdate } from "@codemirror/view"
import { EditorSelection, Prec } from "@codemirror/state"
import { inlineEditor } from "./inline-editor.js"
import type { Cell } from "./table-model.js"

const inlineParser = parser.configure([Strikethrough, {
  defineNodes: ["CellLink", "CellHighlight"],
  parseInline: [{
    name: "TableInline", before: "Link",
    parse(cx, ch, pos) {
      if (ch !== 33 && ch !== 91 && ch !== 61) return -1
      const match = /^(?:!?\[\[[^\]\n]+\]\]|==[^=\n]+==)/.exec(cx.text.slice(pos - cx.offset))
      if (!match) return -1
      return cx.addElement(cx.elt(ch === 61 ? "CellHighlight" : "CellLink", pos, pos + match[0].length))
    },
  }],
}])
const tags: Record<string, string> = { StrongEmphasis: "b", Emphasis: "i", InlineCode: "code",
  Strikethrough: "s", Link: "u", Image: "u", CellLink: "u", CellHighlight: "mark" }

// Offsets in the editable cell, before the parser's two-character prefix.
const offsets = new WeakMap<Node, number>()
export function caretAt(cell: HTMLElement, event: MouseEvent) {
  const pos = cell.ownerDocument.caretPositionFromPoint?.(event.clientX, event.clientY)
  const offset = pos && offsets.get(pos.offsetNode)
  if (pos && offset != null && cell.contains(pos.offsetNode)) return offset + pos.offset
  const rect = cell.getBoundingClientRect()
  return event.clientX < rect.left + rect.width / 2 ? 0 : Infinity
}

export function paint(cell: HTMLElement, raw: string) {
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
    if (node.name === "CellLink") {
      const start = node.from + (text[node.from] === "!" ? 3 : 2)
      const [path, label] = text.slice(start, node.to - 2).split("|")
      if (label && !/^\d+(x\d+)?$/.test(label)) literal(el, start + path.length + 1, node.to - 2)
      else literal(el, start, start + path.length)
      return
    }
    if (node.name === "CellHighlight") {
      const prefix = /^[🔴🟠🟡🟢🔵🟣]/u.exec(text.slice(node.from + 2))
      literal(el, node.from + 2 + (prefix?.[0].length ?? 0), node.to - 2)
      return
    }
    let pos = Math.max(2, node.from)
    for (let child = node.firstChild; child; child = child.nextSibling) {
      literal(el, pos, child.from)
      const tag = tags[child.name]
      if (child.name === "HTMLTag" && /^<br\s*\/?>$/i.test(text.slice(child.from, child.to))) {
        el.append(doc.createElement("br"))
        removed += child.to - child.from - 1
      } else if (tag) {
        const part = doc.createElement(tag)
        append(part, child)
        el.append(part)
      } else if (child.name === "Escape") literal(el, child.from + 1, child.to)
      else if (!/Mark$|^(URL|LinkTitle)$/.test(child.name)) append(el, child)
      pos = child.to
    }
    literal(el, pos, node.to)
  }
  append(cell, inlineParser.parse(text).topNode)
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
  const editor = new EditorView({
    parent: cell, doc: text,
    extensions: [
      Prec.highest(EditorView.domEventHandlers({ keydown: onKey })),
      EditorView.contentAttributes.of({ "aria-label": "Row " + (pos.row + 1) + ", column " + (pos.col + 1) }),
      EditorView.editorAttributes.of({ class: "cm-lp-cell-editor" }),
      EditorView.lineWrapping,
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
