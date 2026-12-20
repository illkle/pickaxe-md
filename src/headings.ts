import { Decoration, EditorView } from "@codemirror/view"
import { previewMode, previewSelection, type PreviewFeature } from "./index.js"

const hidden = Decoration.replace({ previewHeading: true })
const trailing = Decoration.replace({ previewHeading: true, trailing: true })

/** ATX headings, including optional closing hashes. */
export const headings: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-line:has(.cm-lp-h2)": { lineHeight: "1" },
    ".cm-lp-heading-line": { paddingBlockStart: "var(--cm-lp-heading-gap, 1em)" },
    ".cm-line:has(.cm-lp-heading) + .cm-line:has(> br:only-child) + .cm-lp-heading-line": { "--cm-lp-heading-gap": "0px" },
    ".cm-lp-h1, .cm-lp-foldable:has(.cm-lp-h1) .cm-lp-ellipsis": { fontSize: "1.618em", fontWeight: "700", lineHeight: "1.2", letterSpacing: "-.015em" },
    ".cm-lp-h2, .cm-lp-foldable:has(.cm-lp-h2) .cm-lp-ellipsis": { fontSize: "1.462em", fontWeight: "680", lineHeight: "1.2", letterSpacing: "-.011em" },
    ".cm-lp-h3, .cm-lp-foldable:has(.cm-lp-h3) .cm-lp-ellipsis": { fontSize: "1.318em", fontWeight: "660", lineHeight: "1.3", letterSpacing: "-.008em" },
    ".cm-lp-h4, .cm-lp-foldable:has(.cm-lp-h4) .cm-lp-ellipsis": { fontSize: "1.188em", fontWeight: "640", lineHeight: "1.4", letterSpacing: "-.005em" },
    ".cm-lp-h5, .cm-lp-foldable:has(.cm-lp-h5) .cm-lp-ellipsis": { fontSize: "1.076em", fontWeight: "620", lineHeight: "1.5", letterSpacing: "-.002em" },
    ".cm-lp-h6, .cm-lp-foldable:has(.cm-lp-h6) .cm-lp-ellipsis": { fontSize: "1em", fontWeight: "600", lineHeight: "1.5" },
  }),
  decorate(ref, state, ranges) {
    const match = /^(ATX|Setext)Heading([1-6])$/.exec(ref.name)
    if (!match) return
    const line = state.doc.lineAt(ref.from)
    const source = previewMode(state) === "source"
    const active = source || previewSelection(state).ranges.some(r => r.from <= line.to && r.to >= line.from)
    if (!source) ranges.push(Decoration.line({ class: "cm-lp-heading-line" }).range(line.from))
    const opening = ref.node.getChild("HeaderMark")
    if (!opening) return
    const title = Decoration.mark({ class: "cm-lp-heading cm-lp-h" + match[2] })
    if (match[1] === "Setext") {
      ranges.push(title.range(ref.from, state.doc.lineAt(opening.from).from - 1),
        Decoration.mark({ class: "cm-lp-mark" }).range(opening.from, opening.to))
      return
    }

    // Closing hashes can touch the final word. An escaped hash or a run
    // followed by whitespace is part of the title.
    const suffix = /(?<!\\)#+$/.exec(state.doc.sliceString(opening.to, line.to))
    const end = suffix ? line.to - suffix[0].length : ref.to
    const text = state.doc.sliceString(opening.to, end)
    const from = opening.to + text.length - text.trimStart().length
    const to = opening.to + text.trimEnd().length
    // An empty heading has no other visible content when the cursor leaves.
    if (from >= to) {
      ranges.push(title.range(ref.from, ref.to), Decoration.mark({ class: "cm-lp-mark" }).range(ref.from, ref.to))
      return
    }

    const marker = active ? Decoration.mark({ class: "cm-lp-mark" }) : hidden
    ranges.push(marker.range(ref.from, from), title.range(active ? ref.from : from, active ? ref.to : to))
    if (suffix && end < ref.to) ranges.push((active ? marker : trailing).range(end, ref.to))
  },
}
