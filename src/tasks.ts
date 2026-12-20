import { Decoration, WidgetType, type EditorView } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

class Checkbox extends WidgetType {
  constructor(readonly checked: boolean, readonly readOnly: boolean, readonly size: number) {
    super()
  }

  eq(other: Checkbox) {
    return this.checked === other.checked && this.readOnly === other.readOnly && this.size === other.size
  }

  toDOM(view: EditorView) {
    const box = view.dom.ownerDocument.createElement("input")
    box.type = "checkbox"
    box.className = "cm-lp-task"
    box.checked = this.checked
    box.disabled = this.readOnly
    box.setAttribute("aria-label", "Toggle task")
    box.addEventListener("change", () => {
      // The host may reject the edit. Only the next widget should show a new status.
      box.checked = this.checked
      if (view.state.readOnly) return
      // CodeMirror can reuse this DOM node after edits above the task.
      const from = view.posAtDOM(box) + 1
      view.dispatch({
        changes: { from, to: from + this.size, insert: this.checked ? " " : "x" },
        userEvent: "input.task",
      })
    })
    return box
  }
}

/** Requires a Markdown parser configured with TaskList from @lezer/markdown. */
export const tasks: PreviewFeature = {
  reveal: "never",
  decorate(ref, state, ranges) {
    if (ref.name !== "TaskMarker") return
    const line = state.doc.lineAt(ref.from)
    const start = Math.max(line.from, ref.node.parent?.parent?.from ?? ref.from)
    if (state.selection.ranges.some(r => r.from <= ref.to && r.to >= start)) return
    const checked = state.doc.sliceString(ref.from + 1, ref.to - 1) !== " "
    const widget = new Checkbox(checked, state.readOnly, ref.to - ref.from - 2)
    ranges.push(Decoration.replace({ widget }).range(ref.from, ref.to))
  },
}
