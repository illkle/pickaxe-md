import { Decoration, WidgetType, EditorView } from "@codemirror/view"
import { previewSelection, type PreviewFeature } from "./index.js"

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
  theme: EditorView.baseTheme({
    "input.cm-lp-task": {
      appearance: "none", display: "inline-block", position: "relative",
      width: "1em", height: "1em", fontSize: "inherit", margin: "0 .25em 0 .4167em",
      verticalAlign: "-.16em", borderRadius: "4px", border: "1px solid var(--cm-lp-muted, #888)",
      cursor: "pointer", backgroundColor: "transparent",
    },
    "input.cm-lp-task:checked": {
      borderColor: "transparent", backgroundColor: "var(--cm-lp-interactive, #8b5cf6)",
    },
    "input.cm-lp-task:checked::after": {
      content: '""', width: ".44em", height: ".22em", position: "absolute", left: ".15em", top: ".19em",
      borderInlineStart: "2px solid light-dark(white, #211733)", borderBottom: "2px solid light-dark(white, #211733)",
      transform: "rotate(-45deg)", direction: "ltr",
    },
    "input.cm-lp-task:disabled": { cursor: "default" },
    ".cm-lp-task-mark.cm-lp-mark": { color: "var(--cm-lp-muted,#888)", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
    ".cm-lp-complete-marker": { textDecoration: "line-through" },
    ".cm-lp-complete": { color: "var(--cm-lp-muted, #888)", textDecoration: "line-through" },
  }),
  decorate(ref, state, ranges) {
    if (ref.name !== "TaskMarker") return
    const symbol = state.doc.sliceString(ref.from + 1, ref.to - 1)
    const line = state.doc.lineAt(ref.from)
    if (line.text.slice(0, ref.from - line.from).includes(">")) return
    const item = ref.node.parent?.parent
    if (item?.name === "ListItem" && item.from < line.from) return
    if (/^[xX]$/.test(symbol) && ref.to < line.to) {
      ranges.push(Decoration.mark({ class: "cm-lp-complete" }).range(ref.to, line.to))
    }
    const start = Math.max(line.from, ref.node.parent?.parent?.from ?? ref.from)
    if (previewSelection(state).ranges.some(r => r.from <= ref.to && r.to >= start)) {
      if (/^[xX]$/.test(symbol)) ranges.push(Decoration.mark({ class: "cm-lp-complete-marker" }).range(start, ref.to))
      ranges.push(Decoration.mark({ class: "cm-lp-task-mark cm-lp-mark" }).range(ref.from, ref.to))
      return
    }
    const checked = symbol !== " "
    const widget = new Checkbox(checked, state.readOnly, ref.to - ref.from - 2)
    ranges.push(Decoration.replace({ widget }).range(ref.from, ref.to))
  },
}
