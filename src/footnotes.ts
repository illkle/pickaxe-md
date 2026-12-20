import { syntaxTree } from "@codemirror/language"
import { Decoration, EditorView } from "@codemirror/view"
import type { CoreFeature } from "./core.js"

const definition = /^\[\^([^\]\s]+)\]:[ \t]*/
export const footnotes: CoreFeature = {
  syntax: {
    defineNodes: ["NoteRef", "InlineNote", { name: "NoteDefinition", block: true }, "NoteLabel"],
    parseBlock: [{
      name: "NoteDefinition", before: "LinkReference",
      parse(cx, line) {
        const match = definition.exec(line.text.slice(line.pos))
        if (!match) return false
        const start = cx.lineStart + line.pos
        const body = start + match[0].length
        const children = [cx.elt("NoteLabel", start, body)]
        let end = cx.lineStart + line.text.length
        children.push(...cx.parser.parseInline(line.text.slice(body - cx.lineStart), body))
        while (cx.nextLine() && /^(?: {4}|\t)/.test(line.text)) {
          children.push(...cx.parser.parseInline(line.text, cx.lineStart))
          end = cx.lineStart + line.text.length
        }
        cx.addElement(cx.elt("NoteDefinition", start, end, children))
        return true
      },
    }],
    parseInline: [{
      name: "NoteRef", before: "Link",
      parse(cx, ch, pos) {
        if (ch === 91 && cx.char(pos + 1) === 94) {
          const ref = /^\[\^[^\]\s]+\]/.exec(cx.text.slice(pos - cx.offset))
          if (ref) return cx.addElement(cx.elt("NoteRef", pos, pos + ref[0].length))
        }
        if (ch !== 94 || cx.char(pos + 1) !== 91) return -1
        const end = cx.text.indexOf("]", pos - cx.offset + 2) + cx.offset
        if (end <= pos + 2 || cx.slice(pos, end).includes("\n")) return -1
        return cx.addElement(cx.elt("InlineNote", pos, end + 1, cx.parser.parseInline(cx.slice(pos + 2, end), pos + 2)))
      },
    }],
  },
  reveal: "never",
  theme: [
    EditorView.baseTheme({
      ".cm-lp-note": { verticalAlign: "super", fontSize: ".8em", cursor: "pointer", lineHeight: "1" },
      ".cm-lp-definition": { fontSize: ".87em" },
    }),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const target = (event.target as Element).closest<HTMLElement>("[data-lp-note]")
        if (!target || !(event.metaKey || event.ctrlKey)) return false
        const type = target.dataset.definition ? "NoteRef" : "NoteLabel"
        let anchor: number | undefined
        syntaxTree(view.state).iterate({ enter(n) {
          if (n.name === type && anchor == null &&
            view.state.sliceDoc(n.from, n.to).split("]")[0].slice(2) === target.dataset.lpNote) anchor = n.from
        } })
        if (anchor == null) return false
        view.dispatch({ selection: { anchor }, scrollIntoView: true })
        return true
      },
    }),
  ],
  decorate(n, state, ranges) {
    if (n.name === "NoteDefinition") {
      ranges.push(Decoration.mark({ class: "cm-lp-definition" }).range(n.from, n.to))
      return
    }
    if (!["NoteLabel", "NoteRef", "InlineNote"].includes(n.name)) return
    const label = n.name === "NoteLabel"
    const active = state.selection.ranges.some(r => r.from <= n.to && r.to >= n.from)
    const attributes: Record<string, string> = {}
    if (n.name !== "InlineNote") {
      attributes["data-lp-note"] = state.sliceDoc(n.from, n.to).split("]")[0].slice(2)
      if (label) attributes["data-definition"] = "true"
    }
    ranges.push(Decoration.mark({ class: "cm-lp-note", attributes }).range(n.from, n.to))
    if (label && !active) {
      const close = n.from + 2 + attributes["data-lp-note"].length
      ranges.push(Decoration.replace({}).range(n.from, n.from + 2), Decoration.replace({}).range(close, close + 2))
    }
  },
}
