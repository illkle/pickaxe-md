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
  theme: EditorView.baseTheme({
    ".cm-lp-bullet, .cm-lp-number": { opacity: "0.75" },
    ".cm-lp-number": { fontVariantNumeric: "tabular-nums" },
  }),
  decorate(ref, state, ranges) {
    if (ref.name !== "ListMark") return
    const marker = ref.node
    if (marker.parent?.parent?.name === "OrderedList") {
      ranges.push(number.range(ref.from, ref.to))
      return
    }
    // A task already has a visible marker. Keep its original indentation.
    const next = marker.nextSibling
    if (next?.name === "Task" && next.from <= state.doc.lineAt(ref.to).to) {
      ranges.push(hidden.range(ref.from, next.from))
    } else {
      ranges.push(bullet.range(ref.from, ref.to))
    }
  },
}
