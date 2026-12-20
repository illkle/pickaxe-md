import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

class Bullet extends WidgetType {
  toDOM(view: EditorView) {
    const bullet = view.dom.ownerDocument.createElement("span")
    bullet.className = "cm-lp-bullet"
    bullet.textContent = "•"
    return bullet
  }

  ignoreEvent() {
    return false
  }
}

const bullet = Decoration.replace({ widget: new Bullet() })
const number = Decoration.mark({ class: "cm-lp-number" })
const hidden = Decoration.replace({})

export const lists: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-lp-bullet, .cm-lp-number": { opacity: "0.75" },
    ".cm-lp-number": { fontVariantNumeric: "tabular-nums" },
  }),
  decorate(ref, state, ranges) {
    if (ref.name !== "ListMark") return
    const marker = ref.node
    const next = marker.nextSibling
    const task = next?.name === "Task" && next.from <= state.doc.lineAt(ref.to).to
    const end = task ? next.firstChild?.to ?? ref.to : ref.to
    if (state.selection.ranges.some(r => r.from <= end && r.to >= ref.from)) return
    if (marker.parent?.parent?.name === "OrderedList") {
      ranges.push(number.range(ref.from, ref.to))
      return
    }
    // A task already has a visible marker. Keep its original indentation.
    if (task) {
      ranges.push(hidden.range(ref.from, next.from))
    } else {
      ranges.push(bullet.range(ref.from, ref.to))
    }
  },
}
