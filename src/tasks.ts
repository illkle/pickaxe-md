import { Decoration, WidgetType, type EditorView } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

class Checkbox extends WidgetType {
  constructor(readonly checked: boolean, readonly readOnly: boolean) {
    super()
  }

  eq(other: Checkbox) {
    return this.checked === other.checked && this.readOnly === other.readOnly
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
        changes: { from, to: from + 1, insert: this.checked ? " " : "x" },
        userEvent: "input.task",
      })
    })
    return box
  }
}

/** Requires a Markdown parser configured with TaskList from @lezer/markdown. */
export const tasks: PreviewFeature = {
  decorate(ref, state, ranges) {
    if (ref.name !== "TaskMarker") return
    const checked = state.doc.sliceString(ref.from + 1, ref.from + 2) !== " "
    const widget = new Checkbox(checked, state.readOnly)
    ranges.push(Decoration.replace({ widget }).range(ref.from, ref.to))
  },
}
