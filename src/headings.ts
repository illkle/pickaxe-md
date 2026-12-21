import { Decoration, EditorView } from "@codemirror/view"
import { previewMode, previewSelection, type PreviewFeature } from "./index.js"

const hidden = Decoration.replace({ previewHeading: true })
const trailing = Decoration.replace({ previewHeading: true, trailing: true })

/** ATX headings, including optional closing hashes. */
export const headings: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-line:has(.cm-lp-h2)": { lineHeight: "1" },
    ".cm-lp-heading .cm-lp-code, .cm-lp-heading .cm-lp-tag": { fontSize: "inherit" },
    // CodeMirror inserts baseline-aligned images beside hidden markers.
    // A full heading em there would make the line taller on focus.
    ".cm-lp-heading .cm-widgetBuffer": { height: ".75em" },
    ".cm-lp-heading-line": { paddingBlockStart: "var(--cm-lp-heading-gap, 1em)" },
    ".cm-line:has(.cm-lp-heading) + .cm-line:has(> br:only-child) + .cm-lp-heading-line": { "--cm-lp-heading-gap": "0px" },
    ".cm-lp-h1, .cm-lp-foldable:has(.cm-lp-h1) .cm-lp-ellipsis": { fontSize: "1.618em", fontWeight: "700", "--cm-lp-strong-weight": "900", lineHeight: "1.2", letterSpacing: "-.015em" },
    ".cm-lp-h2, .cm-lp-foldable:has(.cm-lp-h2) .cm-lp-ellipsis": { fontSize: "1.462em", fontWeight: "680", "--cm-lp-strong-weight": "880", lineHeight: "1.2", letterSpacing: "-.011em" },
    ".cm-lp-h3, .cm-lp-foldable:has(.cm-lp-h3) .cm-lp-ellipsis": { fontSize: "1.318em", fontWeight: "660", "--cm-lp-strong-weight": "860", lineHeight: "1.3", letterSpacing: "-.008em" },
    ".cm-lp-h4, .cm-lp-foldable:has(.cm-lp-h4) .cm-lp-ellipsis": { fontSize: "1.188em", fontWeight: "640", "--cm-lp-strong-weight": "840", lineHeight: "1.4", letterSpacing: "-.005em" },
    ".cm-lp-h5, .cm-lp-foldable:has(.cm-lp-h5) .cm-lp-ellipsis": { fontSize: "1.076em", fontWeight: "620", "--cm-lp-strong-weight": "820", lineHeight: "1.5", letterSpacing: "-.002em" },
    ".cm-lp-h6, .cm-lp-foldable:has(.cm-lp-h6) .cm-lp-ellipsis": { fontSize: "1em", fontWeight: "600", "--cm-lp-strong-weight": "800", lineHeight: "1.5" },
  }),
  decorate(ref, state, ranges) {
    const match = /^(ATX|Setext)Heading([1-6])$/.exec(ref.name)
    if (!match) return
    const line = state.doc.lineAt(ref.from)
    const opening = ref.node.getChild("HeaderMark")
    if (!opening || (match[1] === "ATX" && state.sliceDoc(opening.to, opening.to + 1) === "\t")) return
    const source = previewMode(state) === "source"
    const active = source || previewSelection(state).ranges.some(r => r.from <= line.to && r.to >= line.from)
    if (!source) ranges.push(Decoration.line({ class: "cm-lp-heading-line" }).range(line.from))
    const title = Decoration.mark({ class: "cm-lp-heading cm-lp-h" + match[2] })
    if (match[1] === "Setext") {
      const underline = state.doc.lineAt(opening.from)
      ranges.push(title.range(ref.from, underline.from - 1))
      // Short unindented rules share the heading's line height until
      // the third sign makes a separate underline.
      if (opening.from === underline.from && opening.to - opening.from < 3) {
        if (!source) ranges.push(Decoration.line({ class: "cm-lp-heading-line" }).range(underline.from))
        ranges.push(Decoration.mark({ class: "cm-lp-heading cm-lp-h" + match[2] + " cm-lp-mark" }).range(underline.from, underline.to))
      } else ranges.push(Decoration.mark({ class: "cm-lp-mark" }).range(opening.from, opening.to))
      return
    }

    // Closing hashes can touch the final word. An escaped hash or a run
    // followed by whitespace is part of the title.
    const suffix = /(?<!\\)#+$/.exec(state.doc.sliceString(opening.to, line.to))
    const end = suffix ? line.to - suffix[0].length : ref.to
    // Exactly one space belongs to the opening marker. Any further
    // spaces are part of the title, including at a soft line boundary.
    const from = opening.to + 1
    // An empty heading has no other visible content when the cursor leaves.
    if (from >= end || !suffix && !state.sliceDoc(from, end).trim()) {
      ranges.push(title.range(ref.from, ref.to), Decoration.mark({ class: "cm-lp-mark" }).range(ref.from, ref.to))
      return
    }

    const marker = active ? Decoration.mark({ class: "cm-lp-mark" }) : hidden
    ranges.push(marker.range(ref.from, from))
    if (active) ranges.push(title.range(ref.from, ref.to))
    else {
      // Keep the text runs on either side of hidden inline markers
      // separate. CodeMirror uses these boundaries for vertical movement
      // when the first glyph and the hidden prefix have identical x.
      let start = from
      const run = (pos: number) => {
        if (start < pos && pos <= end) {
          ranges.push(title.range(start, pos))
          start = pos
        }
      }
      for (let child = opening.nextSibling; child && child.from < end; child = child.nextSibling) {
        run(child.from)
        if (child.name === "Hashtag") run(child.from + 1)
        run(child.to)
      }
      const spaces = / {2,}$/.exec(state.sliceDoc(start, end))
      if (spaces) {
        run(end - spaces[0].length)
        run(end - 1)
      }
      run(end)
    }
    if (suffix && end < ref.to) ranges.push((active ? marker : trailing).range(end, ref.to))
  },
}
