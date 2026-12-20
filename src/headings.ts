import { Decoration, EditorView } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

const hidden = Decoration.replace({})

/** ATX headings, including optional closing hashes. */
export const headings: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-lp-heading": { fontWeight: "700", lineHeight: "1.25", letterSpacing: "-0.015em" },
    ".cm-lp-heading-line": { paddingBlockStart: "var(--cm-lp-heading-gap, 1em)" },
    ".cm-line:has(.cm-lp-heading) + .cm-line:has(> br:only-child) + .cm-lp-heading-line": { "--cm-lp-heading-gap": "0px" },
    ".cm-lp-h1": { fontSize: "1.60em" },
    ".cm-lp-h2": { fontSize: "1.42em" },
    ".cm-lp-h3": { fontSize: "1.3em" },
    ".cm-lp-h4": { fontSize: "1.15em" },
    ".cm-lp-h5": { fontSize: "1.05em" },
    ".cm-lp-h6": { fontSize: "1em" },
  }),
  decorate(ref, state, ranges) {
    const match = /^ATXHeading([1-6])$/.exec(ref.name)
    if (!match) return
    const line = state.doc.lineAt(ref.from)
    const active = state.selection.ranges.some(r => r.from <= line.to && r.to >= line.from)
    if (line.number > 1) ranges.push(Decoration.line({ class: "cm-lp-heading-line" }).range(line.from))
    const [opening, closing] = ref.node.getChildren("HeaderMark")
    if (!opening) return

    const end = closing?.from ?? ref.to
    const text = state.doc.sliceString(opening.to, end)
    const from = opening.to + text.length - text.trimStart().length
    const to = opening.to + text.trimEnd().length
    const title = Decoration.mark({ class: `cm-lp-heading cm-lp-h${match[1]}` })
    // An empty heading has no other visible content when the cursor leaves.
    if (from >= to) {
      ranges.push(title.range(ref.from, ref.to), Decoration.mark({ class: "cm-lp-mark" }).range(ref.from, ref.to))
      return
    }

    const marker = active ? Decoration.mark({ class: "cm-lp-mark" }) : hidden
    ranges.push(marker.range(ref.from, from), title.range(active ? ref.from : from, active ? ref.to : to))
    if (closing) ranges.push(marker.range(to, ref.to))
  },
}
