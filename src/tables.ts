import { Decoration, EditorView, WidgetType, type Command } from "@codemirror/view"
import { Annotation, EditorState, findClusterBreak, Prec, StateEffect, StateField, Text, Transaction, type Extension } from "@codemirror/state"
import { NodeWeakMap } from "@lezer/common"
import { visualEdge } from "./direction.js"
import { tableHTML } from "./table-clipboard.js"
import { copyBlock, staticBlock } from "./static-block.js"
import { tableSyntax } from "./table-syntax.js"
import type { CoreFeature } from "./core.js"
import { previewBlocks } from "./preview-blocks.js"
import { previewMode, setPreviewMode } from "./index.js"
import { tableModel } from "./table-model.js"
import { TableGrid, grids, visibleGrids } from "./table-grid.js"
import type { TableOptions } from "./table-menu.js"
import { closePopup, menuTheme } from "./menu.js"
import { inlineEditor, inlineHTML, inlineImage, type InlineHTML, type InlineImage } from "./inline-editor.js"
import { cellTheme } from "./table-cell.js"

export type { TableCommand, TableContext, TableMenuItem, TableMenuTarget, TableOptions } from "./table-menu.js"
export type { TableAction, TableSelection } from "./table-model.js"

class Grid extends WidgetType {
  constructor(readonly raw: string, readonly readOnly: boolean, readonly selected: boolean,
    readonly options: TableOptions, readonly image: InlineImage | undefined, readonly html: InlineHTML | undefined,
    readonly editors: readonly (() => Extension)[], readonly passive = false) { super() }
  eq(other: Grid) {
    return this.raw === other.raw && this.selected === other.selected && this.sameConfig(other)
  }
  private sameConfig(other: Grid) {
    return this.passive === other.passive && this.readOnly === other.readOnly && this.options === other.options && this.editors === other.editors &&
      this.image === other.image && this.html === other.html
  }
  updateDOM(dom: HTMLElement, _view: EditorView, previous: this) {
    const grid = grids.get(dom)
    if (!grid || grid.raw !== this.raw) return false
    if (!this.sameConfig(previous)) {
      if (!this.passive && !previous.passive) grid.restoreOnReconfigure()
      return false
    }
    dom.classList.toggle("cm-lp-table-selected", this.selected)
    return true
  }
  toDOM(view: EditorView) {
    const grid = new TableGrid(view, this.raw, this.options, this.image, this.html, (from, to) => {
      view.dispatch({ effects: editSource.of({ from, to }), selection: { anchor: from + 1 }, scrollIntoView: true })
      view.focus()
    }, this.passive)
    grid.box.classList.toggle("cm-lp-table-selected", this.selected)
    return grid.box
  }
  ignoreEvent(event: Event) { return !this.passive || event.type !== "contextmenu" }
  destroy(dom: HTMLElement) { grids.get(dom)?.destroy() }
}
// A document selection may pass through any part of the table. Only an
// explicit request to edit Markdown should replace the grid with source.
const editSource = StateEffect.define<{ from: number, to: number }>()
const sourceTable = StateField.define<{ from: number, to: number } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(editSource)) return effect.value
      if (effect.is(setPreviewMode)) return null
    }
    if (!value) return null
    const from = tr.changes.mapPos(value.from, -1), to = tr.changes.mapPos(value.to, 1)
    return tr.newSelection.ranges.some(r => r.head >= from && r.head <= to) ? { from, to } : null
  },
})

// Restoring the separator above a table is an edit in the parent
// document. Even if the mapped selection touches a grid, stay outside.
const restoredBoundary = Annotation.define<boolean>()

// A search result, Source mode switch or word movement can place the
// parent selection in a cell without an arrow key or click on the grid.
// Focus the nested editor after CM finishes applying the parent update.
const follow = (display: ReturnType<typeof previewBlocks>) => EditorView.updateListener.of(update => {
  const { view, state, startState } = update
  if (update.docChanged) closePopup(view)
  if (!update.selectionSet && !update.focusChanged && !update.transactions.some(tr => tr.effects.some(e => e.is(setPreviewMode)))) return
  if (!view.hasFocus || state.readOnly || view.composing || previewMode(state) !== "live" ||
      state.selection.ranges.length !== 1 || update.transactions.some(tr => tr.annotation(restoredBoundary))) return
  const { main } = state.selection
  const row = state.doc.lineAt(main.head)
  if (main.from < row.from || !row.text.includes("|")) return
  const grid = visibleGrids(view).find(g => main.from >= g.from && main.to <= g.to)
  if (!grid) return
  if (update.docChanged) {
    // When typing a separator, the parent still owns the next pipe or
    // Enter. Deleting a paragraph can likewise expose a new grid.
    const input = update.transactions.some(tr => tr.isUserEvent("input"))
    if (input && grid.rowCount === 1 && main.head === grid.to) return
    if (input && main.head === grid.from || update.transactions.some(tr => tr.isUserEvent("delete.line"))) {
      const previous = update.changes.invertedDesc.mapPos(grid.from, 1)
      let existed = false
      startState.field(display, false)?.decorations.between(previous, previous, from => {
        if (from === previous) existed = true
      })
      if (!existed) return
    }
  }
  // Delimiters have no cell coordinate. The old caret's side of the
  // grid determines which row receives focus, even for a collapsed range.
  const backwards = startState.selection.main.head > grid.from
  queueMicrotask(() => {
    if (view.hasFocus && !view.composing && state.doc === view.state.doc && state.selection === view.state.selection)
      grid.followSelection(backwards)
  })
})

// A table needs a boundary above it. Deleting the only separator would
// turn its rows into prose. Backspace below the table first selects the
// block so that a second press can remove it in one undoable edit.
const boundaries = (display: ReturnType<typeof previewBlocks>) => Prec.highest(EditorView.domEventHandlers({
  beforeinput(event, view) {
    // At the end of a new table the browser can anchor the native caret
    // in the *preceding* paragraph. Keep typing at the Markdown offset,
    // including the next column of a partially typed separator.
    if (event.inputType !== "insertText" || !event.data || event.isComposing || view.composing) return false
    const { state } = view, { main, ranges } = state.selection
    if (state.readOnly) return false
    const { decorations } = state.field(display)
    if (!decorations.size) return false
    // A native selection spanning a non-editable block can be reported
    // at either end of its DOM node. The next letter would overwrite the
    // first or land in the next grid. Keep the actual Markdown ranges and
    // run the editor's usual input handlers (pairs, host overrides, etc.).
    let touches = false
    for (const { from, to } of ranges) {
      decorations.between(from, to, (start, end) => {
        // A caret just after a completed body has a real text line to
        // receive input below it. Let CM use that native position.
        if (from === to && from === end && end < state.doc.length &&
            state.doc.lineAt(end).number > state.doc.lineAt(start).number + 1 &&
            state.doc.sliceString(end - 1, end) === "|") return
        if (start < to && end >= from) {
          touches = true
          return false
        }
      })
      if (touches) break
    }
    if (!touches) return false
    const text = event.data
    let transaction: Transaction | undefined
    const insert = () => transaction ??= state.update(state.replaceSelection(text), { userEvent: "input.type", scrollIntoView: true })
    if (!state.facet(EditorView.inputHandler).some(handle => handle(view, main.from, main.to, text, insert)))
      view.dispatch(insert())
    return true
  },
  keydown(event, view) {
    // macOS also sends backward-deletion commands via Ctrl-H.
    const backward = event.key === "Backspace" || event.ctrlKey && !event.metaKey &&
      event.key.toLowerCase() === "h" && /Mac|iP(hone|ad|od)/.test(view.dom.ownerDocument.defaultView!.navigator.platform)
    if (!backward && event.key !== "Delete") return false
    const { state } = view, { main, ranges } = state.selection
    if (state.readOnly || view.composing || event.isComposing || ranges.length !== 1 || !main.empty) return false
    const line = state.doc.lineAt(main.head)
    if (main.head !== (backward ? line.from : line.to)) return false
    const grids = visibleGrids(view)
    if (backward) {
      const above = grids.find(g => g.to + 1 === main.head)
      if (above) {
        view.dispatch({ selection: { anchor: main.head, head: above.from }, userEvent: "select", scrollIntoView: true })
        return true
      }
    }
    const before = grids.some(g => g.from === line.to + 1)
    if (line.length === 0 && before && line.number > 1 && state.doc.line(line.number - 1).length) {
      if (backward)
        view.dispatch({ selection: { anchor: main.head - 1 }, userEvent: "select", scrollIntoView: true })
      return true
    }
    return !backward && !!line.length && (before || grids.some(g => g.from === line.to + 2))
  },
}))

const navigation = Prec.high(EditorView.domEventHandlers({
  keydown(event, view) {
    const { state } = view
    if (state.readOnly || view.composing || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        state.selection.ranges.length !== 1 || !event.key.startsWith("Arrow")) return false
    const { main } = state.selection
    if (!main.empty && !event.shiftKey) return false
    const up = event.key === "ArrowUp" || event.key === "ArrowLeft"
    const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight"
    const line = state.doc.lineAt(main.head)
    for (const grid of visibleGrids(view)) {
      const { from, to } = grid
      if (event.shiftKey) {
        if (main.head < from && (up || line.to + 1 !== from) || main.head > to && (!up || line.from !== to + 1)) continue
        if (horizontal && (up ? main.head <= from : main.head >= to)) continue
        const adjacent = line.number + (up ? -1 : 1)
        if (adjacent < 1 || adjacent > state.doc.lines) continue
        const next = state.doc.line(adjacent)
        const edge = main.head === (up ? line.from : line.to)
        const step = edge ? main.head + (up ? -1 : 1) : line.from + findClusterBreak(line.text, main.head - line.from, !up)
        const head = horizontal ? step : Math.min(next.to, next.from + main.head - line.from)
        view.dispatch({ selection: { anchor: main.anchor, head }, userEvent: "select", scrollIntoView: true })
        return true
      }
      if (main.head < from || main.head > to) {
        if (up ? line.from !== to + 1 : line.to + 1 !== from) continue
        if (horizontal ? main.head !== (up ? line.from : line.to) :
          line.length && visualEdge(view, main, !up).head !== (up ? line.from : line.to)) continue
        // Vertical movement enters the matching Markdown column of the
        // adjacent row. Let the usual selection bridge decode cell padding,
        // escaped pipes and soft breaks before focusing its editor.
        const row = state.doc.lineAt(up ? to : from)
        const anchor = horizontal ? (up ? to : from) : Math.min(row.to, row.from + main.head - line.from)
        view.dispatch({ selection: { anchor }, userEvent: "select", scrollIntoView: true })
        return true
      }
      // A freshly typed alignment row or a restored blank line can
      // leave a parent caret on the trailing edge of the widget. Moving
      // away must not wrap it around to the first cell of the grid.
      if (main.head === to && (horizontal || !up)) {
        if (up) {
          const anchor = line.from + findClusterBreak(line.text, line.length, false)
          view.dispatch({ selection: { anchor }, userEvent: "select", scrollIntoView: true })
        } else if (line.number < state.doc.lines) {
          const next = state.doc.line(line.number + 1)
          const anchor = horizontal ? next.from : Math.min(next.to, next.from + line.length)
          view.dispatch({ selection: { anchor }, userEvent: "select", scrollIntoView: true })
        } else if (!horizontal && grid.rowCount > 1) {
          grid.enter({ row: grid.rowCount - 1, col: 0 }, "lastLine")
        }
        return true
      }
      grid.enter({ row: up ? grid.rowCount - 1 : 0, col: 0 }, up ? "lastLine" : 0)
      return true
    }
    return false
  },
}))

const theme = EditorView.baseTheme({
  ".cm-content.cm-lp-tables": { paddingInlineStart: "16px" },
  ".cm-lp-table": {
    overflowX: "auto", padding: "1em", marginInline: "calc(6px - 1em) 2px",
    position: "relative", whiteSpace: "normal", userSelect: "text", scrollbarWidth: "thin",
    "--cm-lp-table-tint": "color-mix(in srgb, var(--cm-lp-interactive,#8b5cf6) 10%, transparent)",
  },
  ".cm-lp-table.cm-lp-static-table": { padding: "0", margin: "0" },
  ".cm-lp-table-body": { position: "relative", width: "fit-content" },
  ".cm-lp-table table": { borderCollapse: "collapse", color: "inherit", font: "inherit", lineHeight: "1.3", position: "relative" },
  ".cm-lp-table-selected table::after, .cm-lp-table [aria-selected=true]::after": {
    content: '""', position: "absolute", inset: "-1px", pointerEvents: "none", background: "var(--cm-lp-table-tint)",
    border: "0 solid var(--cm-lp-interactive,#8b5cf6)", zIndex: "2",
  },
  ".cm-lp-table [data-edges~=left]::after": { left: "-2px", borderLeftWidth: "2px" },
  ".cm-lp-table [data-edges~=right]::after": { right: "-2px", borderRightWidth: "2px" },
  ".cm-lp-table [data-edges~=top]::after": { top: "-2px", borderTopWidth: "2px" },
  ".cm-lp-table [data-edges~=bottom]::after": { bottom: "-2px", borderBottomWidth: "2px" },
  ".cm-lp-table [data-edges~=top][data-edges~=left]::after": { borderTopLeftRadius: "4px" },
  ".cm-lp-table [data-edges~=top][data-edges~=right]::after": { borderTopRightRadius: "4px" },
  ".cm-lp-table [data-edges~=bottom][data-edges~=left]::after": { borderBottomLeftRadius: "4px" },
  ".cm-lp-table [data-edges~=bottom][data-edges~=right]::after": { borderBottomRightRadius: "4px" },
  ".cm-lp-table th": { fontWeight: "600" },
  ".cm-lp-table td, .cm-lp-table th": {
    minWidth: "4em", padding: "0", position: "relative", verticalAlign: "top", userSelect: "text",
    border: "1px solid var(--cm-lp-border,#8885)", cursor: "text", overflowWrap: "normal", wordBreak: "normal", boxSizing: "border-box",
  },
  ".cm-lp-cell-text": { padding: "4px 8px", boxSizing: "border-box", whiteSpace: "break-spaces" },
  // CodeMirror uses the editor bounds to hit-test both visual line ends.
  ".cm-lp-table .cm-lp-cell-editor": { margin: "4px 8px", whiteSpace: "break-spaces" },
  // Chrome makes draggable labels unselectable unless they inherit the
  // cell's selection policy. That also moves clicks beside wrapped links.
  ".cm-lp-cell-text [draggable=true]": { userSelect: "inherit" },
  ".cm-lp-table [aria-selected=true] .cm-lp-cell-text": { userSelect: "none" },
  ".cm-lp-cell-text:empty::before": { content: "'\u00a0'" },
  ".cm-lp-cell-text b": { fontWeight: "600" },
  ".cm-lp-table u, .cm-lp-cell-note": { color: "var(--cm-lp-accent,#9870ea)" },
  ".cm-lp-table-source": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: ".875em" },
  ".cm-lp-table table:focus, .cm-lp-table :is(td,th):focus": { outline: "none" },
  ".cm-lp-table table:not(.cm-lp-has-selection) :is(td,th):focus-within": {
    outline: "2px solid var(--cm-lp-interactive,#9870ea)", outlineOffset: "-1px", zIndex: "1",
  },
  ".cm-lp-has-selection .cm-content": { caretColor: "transparent !important" },
  ".cm-lp-has-selection .cm-cursorLayer": { display: "none" },
  ".cm-lp-table .cm-lp-has-selection ::selection, .cm-lp-table-selected table ::selection": {
    background: "transparent",
  },
  ".cm-lp-table-tool, .cm-lp-table-tools select": {
    position: "absolute", padding: "0", font: "14px/1 system-ui,sans-serif", textAlign: "center",
    color: "light-dark(#aaa,#666)", background: "transparent", border: 0, cursor: "pointer",
    display: "grid", placeItems: "center", opacity: "0", userSelect: "none", zIndex: "3",
  },
  ".cm-lp-table-tool:is(:hover,:focus-visible), .cm-lp-table-tools select:is(:hover,:focus-visible)": { opacity: "1" },
  ".cm-lp-table-tools select": { appearance: "none", top: "-16px", insetInlineStart: "-16px", width: "16px", height: "16px" },
  ".cm-lp-table-tools .cm-lp-addColumn": { insetInlineStart: "100%", top: 0, width: "16px", height: "100%", cursor: "e-resize" },
  ".cm-lp-table-tools .cm-lp-addRow": { insetInlineStart: 0, top: "100%", height: "16px", width: "100%", cursor: "s-resize" },
  ".cm-lp-table-tools button::before": { content: "'+'", fontSize: "16px" },
  ".cm-lp-table .cm-lp-row-handle": { left: "-14px", top: "0", width: "14px", height: "100%", cursor: "grab", touchAction: "none" },
  ".cm-lp-table table:dir(rtl) .cm-lp-row-handle": { left: "auto", right: "-14px" },
  ".cm-lp-table .cm-lp-column-handle": { top: "-14px", left: "0", height: "14px", width: "100%", cursor: "grab", touchAction: "none" },
  ".cm-lp-row-handle::before, .cm-lp-column-handle::before": {
    content: '""', width: "8px", height: "12px",
    background: "radial-gradient(circle, currentColor 1.1px, transparent 1.4px) 0 0/4px 4px",
  },
  ".cm-lp-column-handle::before": { transform: "rotate(90deg)" },
  ".cm-lp-table .cm-lp-moving": {
    opacity: "1", background: "var(--cm-lp-interactive,#8b5cf6)", color: "white", pointerEvents: "none", zIndex: "4",
  },
  ".cm-lp-row-handle": { borderRadius: "4px 0 0 4px" },
  ".cm-lp-column-handle": { borderRadius: "4px 4px 0 0" },
  ".cm-lp-table-drop": {
    position: "absolute", background: "var(--cm-lp-interactive,#8b5cf6)", borderRadius: "2px",
    zIndex: "4", pointerEvents: "none",
  },
})

export function createTables(options: TableOptions = {}): CoreFeature {
  // Lezer may reuse the table at a new position after an edit elsewhere.
  // Check its surroundings separately from the table's own contents.
  const cache = new NodeWeakMap<string | null>()
  const staticTables = staticBlock.of((node, text, state) => {
    if (node.name !== "Table") return
    const raw = text.sliceString(node.from, node.to), model = tableModel(raw)
    if (!model.width || model.rows.length * model.width > 100_000) return
    return new Grid(raw, true, false, options, state.facet(inlineImage)[0], state.facet(inlineHTML)[0], state.facet(inlineEditor), true)
  })
  const display = previewBlocks("Table", (node, state, ranges) => {
    if (node.parent?.name !== "Document" || state.field(sourceTable)?.from === node.from) return
    const prev = state.doc.lineAt(node.from).number - 1
    if (prev && state.doc.line(prev).text.trim() &&
        !/^(?:ATX|Setext)Heading/.test(node.prevSibling?.name ?? "")) return
    let raw = cache.get(node)
    if (raw === undefined) {
      raw = state.doc.sliceString(node.from, node.to)
      if (raw) {
        const model = tableModel(raw)
        if (!model.width || model.rows.length * model.width > 100_000) raw = null
      }
      cache.set(node, raw)
    }
    if (!raw) return
    const selected = state.selection.ranges.some(r => r.from <= node.from && r.to >= node.to)
    const widget = new Grid(raw, state.readOnly, selected, options, state.facet(inlineImage)[0], state.facet(inlineHTML)[0], state.facet(inlineEditor))
    // At a document edge CM needs an editable line beside the block.
    // Without one, a note consisting of a grid has no DOM caret and the
    // browser stops delivering text and composition input altogether.
    ranges.push(Decoration.replace({ widget, block: true, inclusiveStart: node.from > 0,
      inclusiveEnd: node.to < state.doc.length }).range(node.from, node.to))
  }, { selection: "document", changed: tr => tr.startState.field(sourceTable) !== tr.state.field(sourceTable) })
  // Protect an existing grid when typing, pasting or deleting just above
  // it. Map the old boundary through the complete edit so simultaneous
  // cursors share one separator and one history entry. Leave host document
  // replacements, undo, Source and edits inside the grid untouched.
  const separate = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || tr.annotation(Transaction.remote) ||
        !["input", "delete", "move"].some(type => tr.isUserEvent(type))) return tr
    const { decorations } = tr.startState.field(display)
    if (!decorations.size) return tr
    const positions = new Set<number>()
    tr.changes.iterChangedRanges((from, to, after, end) => {
      // Backspace at a heading's end protects a single-character
      // boundary. Word deletion may remove the whole heading text.
      if (tr.isUserEvent("delete.backward") && (from + 1 !== to || after !== end)) return
      decorations.between(to, to + 1, start => {
        if (start < to || start > to + 1 || from >= start) return
        const at = tr.changes.mapPos(start)
        if (at && tr.newDoc.lineAt(at - 1).text.trim()) positions.add(at)
      })
    })
    if (!positions.size) return tr
    const changes = Array.from(positions, from => ({ from, insert: "\n" }))
    return [tr, { changes, sequential: true, annotations: restoredBoundary.of(true) }]
  })
  const copy = copyBlock.of((name, raw, doc) => {
    if (name !== "Table") return
    const model = tableModel(raw)
    if (model.rows.length * model.width > 100_000) return
    const rows = model.read({ top: 0, bottom: model.rows.length - 1, left: 0, right: model.width - 1 })
    return tableHTML(rows, doc)
  })
  return { syntax: tableSyntax, source: true, theme: [sourceTable, staticTables, copy, display, separate, follow(display), boundaries(display), navigation, theme, cellTheme, menuTheme,
    EditorView.contentAttributes.of({ class: "cm-lp-tables" })],
    decorate(node, state, ranges) {
      if (previewMode(state) !== "source") return
      if (node.name === "TableHeader" || node.name === "TableRow" ||
          node.name === "TableDelimiter" && node.node.parent?.name === "Table")
        ranges.push(Decoration.line({ class: "cm-lp-table-source" }).range(state.doc.lineAt(node.from).from))
      if (node.name === "TableDelimiter" && node.from < node.to)
        ranges.push(Decoration.mark({ class: "cm-lp-mark" }).range(node.from, node.to))
    },
  }
}

export const tables = createTables()
export const insertTable: Command = view => {
  if (view.state.readOnly || view.composing) return false
  const { state } = view
  const line = state.doc.lineAt(state.selection.main.anchor)
  const prefix = line.length ? ["", ""] : [""]
  const insert = Text.of([...prefix, "|     |     |", "| --- | --- |", "|     |     |", ""])
  const from = line.to + prefix.length
  view.dispatch({ changes: { from: line.to, insert }, selection: { anchor: from + 1 },
    userEvent: "input.insertTable", scrollIntoView: true })
  if (view.state.doc !== state.doc)
    visibleGrids(view).find(grid => grid.from === from)?.enter({ row: 0, col: 0 }, null)
  return true
}
