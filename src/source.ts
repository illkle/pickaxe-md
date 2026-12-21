import { inlineSpans } from "./continued-formatting.js"
import { Decoration, EditorView } from "@codemirror/view"
import { continuationIndent, hangingTheme, indentWidth, markerWidth } from "./indent.js"
import { externalDestination, revealLink } from "./markers.js"
import { highlightColor } from "./colors.js"
import { listRule } from "./blocks.js"
import { literalInline, markCode, markStyled } from "./inline-literals.js"
import type { PreviewFeature } from "./index.js"
import { syntaxTree } from "@codemirror/language"
import { calloutLabel } from "./quote-context.js"
import { listStart, quoteStart } from "./line-context.js"

const styles: Record<string, string> = {
  StrongEmphasis: "strong", OpenStrong: "strong", Emphasis: "em", OpenItalic: "em",
  Strikethrough: "strike", OpenStrike: "strike", Hashtag: "tag",
  InlineComment: "comment", BlockComment: "comment", QuoteMark: "mark", ListMark: "mark",
  Link: "raw-link", OpenLink: "raw-link", Image: "raw-link", Autolink: "raw-link", LinkMark: "mark",
  URL: "raw-url", HorizontalRule: "raw-muted", TaskMarker: "raw-muted",
}
const punctuation = Decoration.mark({ class: "cm-lp-mark" })

// Source keeps every character visible, including the delimiters. There are
// no replacements, widgets or selection-dependent changes in these styles.
export const sourceText: PreviewFeature = {
  reveal: "never",
  theme: [hangingTheme, EditorView.baseTheme({
    ".cm-lp-raw-link, .cm-lp-raw-url": { color: "var(--cm-lp-accent,#9870ea)" },
    ".cm-lp-raw-url": { textDecoration: "underline", wordBreak: "break-all" },
    ".cm-lp-raw-muted": { lineHeight: "1", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", color: "var(--cm-lp-muted,#888)" },
    ".cm-line.cm-lp-raw-item": { fontVariantNumeric: "tabular-nums", paddingBlock: ".075em", tabSize: "var(--cm-lp-tab,2.25em)" },
  })],
  decorateLine(line, tree, ranges, _active, state) { continuationIndent(line, tree, ranges, state.doc, true) },
  decorate(node, state, ranges) {
    const { name, from, to } = node
    if (from >= to || name === "HorizontalRule" && listRule(node.node, state.doc)) return
    if (name === "QuoteMark" && !quoteStart(state.doc, node.node)) return
    if (name === "ListMark" || name === "TaskMarker") {
      const row = state.doc.lineAt(from)
      const marker = name === "ListMark" ? node.node : node.node.parent?.parent?.getChild("ListMark")
      if (!marker || marker.from < row.from || !listStart(state.doc, marker)) return
    }
    // Bare URLs and definition destinations share the live link parser.
    if (name === "URL") {
      const parent = node.node.parent?.name
      if (parent === "Autolink") {
        if (!externalDestination(state.sliceDoc(from, to), "auto")) return
      } else if (parent !== "Link" && parent !== "Image") return
    }
    if (name === "Escape") ranges.push(punctuation.range(from, from + 1))
    if (name === "Link" || name === "Image") {
      const row = state.doc.lineAt(from)
      const marker = name === "Link" && calloutLabel(state.doc, syntaxTree(state), row, from)
      if (marker) {
        ranges.push(punctuation.range(from, from + marker.length))
        return
      }
      revealLink(node, ranges)
    }
    for (const part of inlineSpans(state, node)) {
      const start = "origin" in part ? part.origin : part.start
      const color = part.kind === "highlight" ? highlightColor(state.sliceDoc(start, start + 2)) : null
      const cls = { bold: "strong", italic: "em", strikethrough: "strike", highlight: "highlight" }[part.kind]
      markStyled(state, ranges, Decoration.mark({ class: "cm-lp-" + cls, attributes: color ?
        { style: "--cm-lp-color:" + color.background } : undefined }), "visualFrom" in part ? part.visualFrom : part.from, part.to)
    }
    if (name === "InlineCode" || name === "OpenCode") {
      if (!literalInline(node.node, state))
        markCode(state, ranges, from, node.node.firstChild!.to, name === "OpenCode" ? to : node.node.lastChild!.from, to, true, true)
      return
    }
    const style = styles[name]
    if (style && !literalInline(node.node, state)) {
      const mark = Decoration.mark({ class: "cm-lp-" + style })
      if (style === "strong" || style === "em" || style === "strike")
        markStyled(state, ranges, mark, from, to)
      else ranges.push(mark.range(from, to))
    }
    if (name === "ListMark") {
      const row = state.doc.lineAt(from)
      ranges.push(Decoration.line({ class: "cm-lp-raw-item cm-lp-hanging" }).range(row.from))
      const prefix = indentWidth(row.text.slice(0, from - row.from))
      const task = node.node.nextSibling
      const joined = task?.name === "Task" && task.from === to + 1 && row.text[to - row.from] === " "
      const width = row.text[to - row.from] === "\t" ? "0px" : markerWidth(state.doc.sliceString(from, to), joined, true, true)
      ranges.push(Decoration.line({ attributes: { style: `--cm-lp-hang:calc(${prefix} + ${width})` } }).range(row.from))
    }
    if ((name === "Highlight" || name === "OpenHighlight") && !literalInline(node.node, state)) {
      const color = highlightColor(state.sliceDoc(node.node.firstChild!.to, node.node.firstChild!.to + 2))
      markStyled(state, ranges, Decoration.mark({ class: "cm-lp-highlight",
        attributes: { style: "--cm-lp-color:" + color.background } }), from, to)
    }
    if (name === "WikiLink" || name === "ImageEmbed") {
      const start = from + (name === "ImageEmbed" ? 3 : 2)
      ranges.push(Decoration.mark({ class: "cm-lp-raw-link" }).range(from, to),
        punctuation.range(from, start), punctuation.range(to - 2, to))
    }
  },
}
