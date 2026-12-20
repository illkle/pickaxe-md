import { Decoration, EditorView } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

const hidden = Decoration.replace({})

/** ATX headings, including optional closing hashes. */
export const headings: PreviewFeature = {
  theme: EditorView.baseTheme({
    ".cm-lp-heading": { fontWeight: "700" },
    ".cm-lp-h1": { fontSize: "1.75em" },
    ".cm-lp-h2": { fontSize: "1.5em" },
    ".cm-lp-h3": { fontSize: "1.3em" },
    ".cm-lp-h4": { fontSize: "1.15em" },
    ".cm-lp-h5": { fontSize: "1.05em" },
    ".cm-lp-h6": { fontSize: "1em" },
  }),
  decorate(ref, state, ranges) {
    const match = /^ATXHeading([1-6])$/.exec(ref.name)
    if (!match) return
    const [opening, closing] = ref.node.getChildren("HeaderMark")
    if (!opening) return

    const end = closing?.from ?? ref.to
    const text = state.doc.sliceString(opening.to, end)
    const from = opening.to + text.length - text.trimStart().length
    const to = opening.to + text.trimEnd().length
    if (from >= to) return

    const title = Decoration.mark({ class: `cm-lp-heading cm-lp-h${match[1]}` })
    ranges.push(hidden.range(ref.from, from), title.range(from, to))
    if (closing) ranges.push(hidden.range(to, ref.to))
  },
}
