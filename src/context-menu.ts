import { selectionStyles } from "./format-state.js"
import type { EditorSelection, Extension } from "@codemirror/state"
import { ViewPlugin, type Command, type EditorView, type ViewUpdate } from "@codemirror/view"
import { blockMenu, imageLabels, isImageCommand, runImageCommand, type BlockMenuTarget } from "./block-menu.js"
import { closePopup, keyboardMenuEvent, menuTheme, popup, type MenuItem } from "./menu.js"
import { insertCodeBlock, insertHorizontalRule, paragraph, paragraphLabels, type ParagraphCommand } from "./paragraph.js"
import { isTextCommand, runTextCommand, textLabels, textMenu, menuItems } from "./text-menu.js"
import { isTargetCommand, runTarget, targetLabels, targetMenu, textTarget, type TextMenuTarget } from "./menu-target.js"

export { insertCodeBlock, insertHorizontalRule, paragraph, type ParagraphCommand }
export type EditorMenuItem = MenuItem
export type EditorInsertCommands = Partial<Record<"footnote" | "table" | "callout", Command>>
const insertLabels = {
  footnote: "Footnote", table: "Table", callout: "Callout", divider: "Horizontal rule", codeBlock: "Code block",
}
const labels = { ...imageLabels, ...textLabels, ...targetLabels, ...paragraphLabels, ...insertLabels }
export type EditorCommand = keyof typeof labels
export type EditorMenuTarget = BlockMenuTarget | TextMenuTarget

export interface EditorContext {
  readonly view: EditorView
  readonly kind: "editor"
  readonly trigger: "keyboard" | "pointer"
  /** Link, tag, footnote or rendered block under the pointer or caret. */
  readonly target: EditorMenuTarget | null
  /** The original ranges, including direction and secondary selections. */
  readonly selection: EditorSelection
  /** Selected Markdown in the main range. */
  readonly text: string
  /** Restore focus and the saved selection. Ignore stale actions after an edit. */
  run(command: EditorCommand): boolean
}

export interface EditorMenuOptions {
  /** Optional commands from the respective feature modules. */
  insert?: EditorInsertCommands
  menuItems?(defaults: readonly EditorMenuItem[], context: EditorContext): readonly EditorMenuItem[]
  /** Render a host menu in place of the built-in popover. */
  onContextMenu?(event: MouseEvent, context: EditorContext, items: readonly EditorMenuItem[]): void
}

/** Use the same actions from a host toolbar, keyboard shortcut or menu. */
export function runEditorCommand(view: EditorView, command: EditorCommand, insert?: EditorInsertCommands): boolean {
  if (isImageCommand(command)) return runImageCommand(blockMenu(view), command)
  if (isTargetCommand(command)) return runTarget(view, command, textTarget(view.state, view.state.selection.main.head))
  if (isTextCommand(command)) return runTextCommand(view, command)
  if (view.state.readOnly || view.composing) return false
  if (command === "divider") return insertHorizontalRule(view)
  if (command === "codeBlock") return insertCodeBlock(view)
  if (command === "footnote" || command === "callout" || command === "table") return insert?.[command]?.(view) ?? false
  return paragraph(view, command)
}

function defaults(ctx: EditorContext, insert: EditorInsertCommands = {}) {
  const item = (id: EditorCommand, separatorBefore = false): MenuItem =>
    ({ id, label: labels[id], separatorBefore, run: () => ctx.run(id) })
  const paragraphs = (Object.keys(paragraphLabels) as ParagraphCommand[])
    .map(id => item(id, id === "heading1" || id === "quote"))
  const blocks = (Object.keys(insertLabels) as (keyof typeof insertLabels)[])
    .filter(id => id === "codeBlock" || id === "divider" || insert[id])
    .map(id => item(id))
  return textMenu(item, paragraphs, blocks, ctx.text)
}

/** Optional document context menu. Nested editors own their own menus. */
export function editorMenu(options: EditorMenuOptions = {}): Extension {
  return [menuTheme, ViewPlugin.fromClass(class {
    constructor(readonly view: EditorView) {
      // Folding widgets own pointer events, including CodeMirror's
      // placeholder. They don't reach the editor's DOM event handlers.
      view.contentDOM.addEventListener("contextmenu", this.foldMenu)
    }

    private foldMenu = (event: MouseEvent) => {
      const target = event.target as Element
      if (target.closest(".cm-editor") === this.view.dom && target.closest(".cm-lp-fold, .cm-lp-ellipsis"))
        this.show(event, false, true)
    }

    update(update: ViewUpdate) { if (update.docChanged) closePopup(this.view) }
    destroy() {
      this.view.contentDOM.removeEventListener("contextmenu", this.foldMenu)
      closePopup(this.view)
    }

    show(event: MouseEvent, keyboard: boolean, fold = false) {
      const { view } = this
      if (event.defaultPrevented || view.state.readOnly || view.composing) return false
      const block = blockMenu(view, keyboard ? undefined : event.target as Element)
      if (!block && !keyboard && (event.target as Element).closest("table")) return false
      let text: TextMenuTarget | null = null
      if (fold) {
        // The arrow may sit outside the editor's text and must not
        // displace the caret, even when another input has focus.
        if ((event.target as Element).closest(".cm-lp-ellipsis")) view.focus()
      } else if (!block && keyboard) text = textTarget(view.state, view.state.selection.main.head)
      else if (!block) {
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
        if (pos == null) return false
        text = textTarget(view.state, pos)
        if (!view.state.selection.ranges.some(r => r.from <= pos && pos <= r.to))
          view.dispatch({ selection: { anchor: pos }, userEvent: "select" })
        view.focus()
      }
      const { doc, selection } = view.state
      const { from, to } = selection.main
      const ctx: EditorContext = {
        view, selection, text: view.state.sliceDoc(from, to), kind: "editor", trigger: keyboard ? "keyboard" : "pointer",
        target: block?.target ?? text,
        run(command) {
          if (!view.dom.isConnected || view.state.doc !== doc || view.state.readOnly || view.composing) return false
          if (isImageCommand(command)) return runImageCommand(block, command)
          view.focus()
          if (!view.state.selection.eq(selection)) view.dispatch({ selection, userEvent: "select" })
          if (isTargetCommand(command)) return !block && runTarget(view, command, text, event)
          return runEditorCommand(view, command, options.insert)
        },
      }
      const base = block ? menuItems(block.items) : menuItems(
        targetMenu(defaults(ctx, options.insert), view, text, ctx.run),
        selectionStyles(view.state))
      const items = options.menuItems?.(base, ctx) ?? base
      closePopup(view)
      event.preventDefault()
      if (options.onContextMenu) options.onContextMenu(event, ctx, items)
      else popup(view, items, event, view.contentDOM, "editor", "Editor", keyboard, () => view.focus())
      return true
    }
  }, {
    eventHandlers: {
      contextmenu(event) {
        const target = event.target as Element
        if (target.closest(".cm-editor") !== this.view.dom) return false
        return this.show(event, false)
      },
      keydown(event) {
        if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return false
        return this.show(keyboardMenuEvent(this.view), true)
      },
    },
  })]
}
