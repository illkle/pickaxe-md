import { imageEnds, inlineParser, labelStart, renderText } from "./rendered-text.js"
import { nativeSelection } from "./dom-selection.js"
import type { SyntaxNode } from "@lezer/common"
import { EditorView, keymap, type Command, type ViewUpdate } from "@codemirror/view"
import { Compartment, EditorSelection, Prec } from "@codemirror/state"
import { cursorDocEnd, cursorDocStart, cursorPageDown, cursorPageUp, selectDocEnd, selectDocStart,
  selectPageDown, selectPageUp } from "@codemirror/commands"
import { inlineEditor, inlineHTML, parentEditor, type InlineHTML } from "./inline-editor.js"
import { htmlPaste, pasteSupport } from "./paste.js"
import { cellBreaks, type Cell } from "./table-model.js"
import { measuringInline } from "./markers.js"
import { visualEdge } from "./direction.js"
import { nodeTarget } from "./menu-target.js"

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
  const value = raw.trim().replace(/\\\|/g, "|")
  const content = cell.ownerDocument.createElement("div")
  content.className = "cm-lp-cell-text"
  renderText(content, value, html, { renderImage, draggable, breaks: cellBreaks(value) })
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
