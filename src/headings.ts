import { Decoration, EditorView } from "@codemirror/view"
import { previewMode, previewRanges, type PreviewFeature } from "./index.js"
import { headingStyles } from "./heading-styles.js"
import { syntaxTree } from "@codemirror/language"
import { headingStart } from "./line-context.js"
import { quoteDepth } from "./quote-context.js"

const hidden = Decoration.replace({ previewHeading: true })
const trailing = Decoration.replace({ previewHeading: true, trailing: true })

/** ATX headings, including optional closing hashes. */
export const headings: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-lp-heading .cm-lp-code, .cm-lp-heading .cm-lp-tag": { fontSize: "inherit" },
    // CodeMirror inserts baseline-aligned images beside hidden markers.
    // A full heading em there would make the line taller on focus.
    ".cm-lp-heading .cm-widgetBuffer, .cm-lp-title-line .cm-widgetBuffer": { height: ".75em" },
    ".cm-lp-heading-line": { paddingBlockStart: "var(--cm-lp-heading-gap, calc(1em / var(--cm-lp-heading-scale)))" },
    ".cm-lp-heading-line + .cm-line:has(> br:only-child) + .cm-lp-heading-line": { "--cm-lp-heading-gap": "0px" },
    ...headingStyles(n => `.cm-line.cm-lp-title-${n}, .cm-line:not(.cm-lp-title-line) .cm-lp-h${n}`),
  }),
  decorate(ref, state, ranges) {
    const match = /^(ATX|Setext)Heading([1-6])$/.exec(ref.name)
    if (!match) return
    const line = state.doc.lineAt(ref.from)
    if (match[1] === "Setext" && quoteDepth(state.doc, syntaxTree(state), line)) return
    const opening = ref.node.getChild("HeaderMark")
    if (!opening || !headingStart(state.doc, ref.node) ||
        (match[1] === "ATX" && state.sliceDoc(opening.to, opening.to + 1) === "\t")) return
    const source = previewMode(state) === "source"
    const active = source || previewRanges(state).some(r => r.from <= line.to && r.to >= line.from)
    // At column zero the whole line supplies the font metrics (including
    // tab stops). Within a list only the label grows. Plain indented
    // headings still hide their delimiters, but use the body font.
    const full = ref.from === line.from
    const row = Decoration.line({ class: "cm-lp-title-line cm-lp-title-" + match[2] + (source ? "" : " cm-lp-heading-line") })
    if (full) ranges.push(row.range(line.from))
    const title = Decoration.mark({ class: full || ref.node.parent?.name === "ListItem"
      ? "cm-lp-heading cm-lp-h" + match[2] : "cm-lp-indented-title" })
    if (match[1] === "Setext") {
      const underline = state.doc.lineAt(opening.from)
      ranges.push(title.range(ref.from, underline.from - 1))
      // Short unindented rules share the heading's line height until
      // the third sign makes a separate underline.
      if (opening.from === underline.from && opening.to - opening.from < 3) {
        ranges.push(row.range(underline.from))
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
