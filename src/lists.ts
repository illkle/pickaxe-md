import { countColumn } from "@codemirror/state"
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
    ".cm-lp-bullet, .cm-lp-number": { color: "var(--cm-lp-muted, #888)" },
    ".cm-lp-bullet": { display: "inline-block", width: "1em", textAlign: "end", textIndent: "0", fontSize: "1.18em", lineHeight: "1" },
    ".cm-lp-list-line": { paddingBlock: "1px" },
    ".cm-line.cm-lp-hanging:not(.cm-lp-quote-row)": {
      paddingInlineStart: "calc(6px + var(--cm-lp-hang))", textIndent: "calc(-1 * var(--cm-lp-hang))",
    },
    ".cm-lp-number": { fontVariantNumeric: "tabular-nums" },
  }),
  decorate(ref, state, ranges) {
    if (ref.name !== "ListMark") return
    const marker = ref.node
    const line = state.doc.lineAt(ref.from)
    ranges.push(Decoration.line({ class: "cm-lp-list-line" }).range(line.from))
    const prefix = line.text.slice(0, ref.from - line.from)
    if (prefix && !prefix.trim()) {
      ranges.push(Decoration.mark({ class: "cm-lp-indent" }).range(line.from, ref.from))
    }
    const next = marker.nextSibling
    const task = next?.name === "Task" && next.from <= line.to
    const end = task ? next.firstChild?.to ?? ref.to : ref.to
    if (state.selection.ranges.some(r => r.from <= end && r.to >= ref.from)) return
    const ordered = marker.parent?.parent?.name === "OrderedList"
    if (!prefix.trim()) {
      const indent = countColumn(prefix, state.tabSize)
      const width = ordered ? (ref.to - ref.from - 1) + "ch + .55em" : task ? "1.95em" : "1.45em"
      ranges.push(Decoration.line({ attributes: {
        class: "cm-lp-hanging",
        style: `--cm-lp-hang:calc(${indent} * var(--cm-lp-space, 1ch) + ${width})`,
      } }).range(line.from))
    }
    if (ordered) {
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
