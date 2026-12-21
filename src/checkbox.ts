import { WidgetType, type EditorView } from "@codemirror/view"

export class Checkbox extends WidgetType {
  constructor(readonly checked: boolean, readonly readOnly: boolean, readonly size: number) {
    super()
  }

  eq(other: Checkbox) {
    return this.checked === other.checked && this.readOnly === other.readOnly && this.size === other.size
  }

  ignoreEvent(event: Event) { return event.type !== "contextmenu" }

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
