import { syntaxTree } from "@codemirror/language"
import type { EditorState, SelectionRange, Text } from "@codemirror/state"
import type { DecorationSet } from "@codemirror/view"
import { literalRanges } from "./index.js"
import type { Tree } from "@lezer/common"
import { highlightColor } from "./colors.js"
import { formattingSpans } from "./inline-runs.js"
import { literalInline } from "./inline-literals.js"

const styles: Record<string, string> = {
  StrongEmphasis: "bold", OpenStrong: "bold", Emphasis: "italic", OpenItalic: "italic",
  Strikethrough: "strikethrough", OpenStrike: "strikethrough", InlineCode: "code", OpenCode: "code",
  InlineComment: "comment", BlockComment: "comment", Highlight: "highlight", OpenHighlight: "highlight",
}

export function selectionStyles(state: EditorState, range = state.selection.main) {
  return formatState(syntaxTree(state), state.doc, range, state.facet(literalRanges))
}

// Commands use the styles shared by all selected text. A caret reports
// the token immediately to its left. Delimiters themselves have no style.
export function formatState(tree: Tree, doc: Text, range: SelectionRange, literals: readonly DecorationSet[] = []) {
  const first = doc.lineAt(range.from), last = doc.lineAt(range.to)
  const headings = new Map<number, number>()
  let color = "Default"
  const edges: { at: number, style: string, delta: number }[] = []
  function span(from: number, to: number, style: string) {
    if (from >= to) return
    edges.push({ at: from, style, delta: 1 }, { at: to, style, delta: -1 })
  }
  for (const set of literals)
    set.between(first.from, last.to, (from, to, d) => { if (!d.spec.htmlComment) span(from, to, "literal") })
  tree.iterate({ from: first.from, to: last.to, enter({ name, from, to, node }) {
    if (name === "FencedCode") {
      // Block syntax does not cancel a style on the selected prose.
      if (first.number !== last.number) span(from, to, "marker")
      return false
    }
    if (name === "CodeBlock") {
      span(doc.lineAt(from).from, to, "code")
      return false
    }
    if (name === "Autolink") {
      const url = doc.sliceString(from + 1, to - 1)
      if (!url.includes("://") && !url.includes("@")) return false
      span(from + 1, to - 1, "literal")
    }
    if (name === "Comment" || name === "CommentBlock") span(from, to, "htmlComment")
    if (name === "LinkLabel" || name === "NoteRef") {
      span(from, from + (name === "NoteRef" ? 2 : 1), "marker")
      span(to - 1, to, "marker")
    }
    if (name === "LinkMark" || name === "Hashtag" && !literalInline(node))
      span(from, name === "LinkMark" ? to : from + 1, "marker")
    const heading = /^(ATX|Setext)Heading([1-6])$/.exec(name)
    if (heading) {
      const row = doc.lineAt(from)
      const prefix = row.text.slice(0, from - row.from)
      const marker = node.getChild("HeaderMark")
      if (!/[>%]/.test(prefix) && (heading[1] === "Setext" ||
          marker && doc.sliceString(marker.to, marker.to + 1) !== "\t")) {
        const level = Number(heading[2])
        headings.set(row.number, level)
        if (heading[1] === "Setext") headings.set(doc.lineAt(to).number, level)
        else if (/\s#+\s*$/.test(row.text)) return false
      }
    }
    if (name === "FormattingRun") {
      for (const part of formattingSpans(node)) {
        if (part.kind === "highlight") {
          const prefix = highlightColor(doc.sliceString(part.start, part.start + 2))
          part.start += prefix.symbol.length
          if (range.head >= part.from && range.head <= part.to) color = prefix.label
        }
        span(part.from, part.start, "marker")
        span(part.start, part.end, part.kind)
        span(part.end, part.to, "marker")
      }
      return
    }
    const style = styles[name]
    if (!style || literalInline(node)) return
    const comment = style === "comment"
    let start = comment ? from + 2 : node.firstChild!.to
    const end = comment ? to - (to >= from + 4 && doc.sliceString(to - 2, to) === "%%" ? 2 : 0)
      : name.startsWith("Open") ? to : node.lastChild!.from
    if (style === "highlight") {
      const prefix = highlightColor(doc.sliceString(start, start + 2))
      start += prefix.symbol.length
      if (range.head >= from && range.head <= to) color = prefix.label
    }
    span(from, start, "marker")
    span(start, end, style)
    span(end, to, "marker")
  } })
  edges.sort((a,b) => a.at - b.at)
  const active = new Map<string, number>()
  let uniform: Set<string> | undefined, heading: number | undefined, next = 0
  for (let i = first.number; i <= last.number; i++) {
    const row = doc.line(i)
    if ((first.number !== last.number || range.empty) && !row.text.trim()) continue
    const level = headings.get(i) ?? 0
    heading = heading == null || heading === level ? level : -1
    if (uniform?.size === 0) continue
    const prefix = /^[ \t]*(?:(?:>[ \t]?)+(?:\[![^\]]+\][-+]?\s*)?)?(?:(?:[-+*]|\d+[.)])[ \t]+)?(?:#{1,6} +)?/.exec(row.text)![0]
    // A heading after a quote marker is literal text in this editor.
    const start = row.from + (level ? prefix : prefix.replace(/#{1,6} +$/, "")).length
    const from = Math.max(start, range.from)
    const indentation = range.empty && range.from === row.from && /^[ \t]/.test(row.text)
    // At a bare line boundary the adjacent token can be plain text,
    // a delimiter or the continuation of an already formatted span.
    const lineStart = !range.empty && range.to === row.from && start === row.from
    const end = row.from + row.text.trimEnd().length
    // Starting a multi-line selection in trailing space still samples
    // the token to its left, which may be plain text or a closing mark.
    const trailing = range.to > row.to && range.from >= end && range.from < row.to
    // Inside trailing whitespace, sample the actual character on the
    // left. An unfinished inline style can extend to the end of the line.
    const to = indentation || lineStart ? row.from + 1 :
      trailing || range.from > end ? range.from : Math.min(end, range.to)
    const left = from > start && (level || prefix.length)
    const previous = range.empty && from === row.from && !row.text.startsWith("%%")
    let at = Math.max(previous ? row.from - 1 : row.from, from - 1)
    if (indentation || lineStart) at = row.from
    while (at < to) {
      while (next < edges.length && edges[next].at <= at) {
        const { style, delta } = edges[next++]
        const count = (active.get(style) ?? 0) + delta
        if (count) active.set(style, count)
        else active.delete(style)
      }
      const until = Math.min(to, edges[next]?.at ?? to)
      if (active.has("literal")) uniform = new Set()
      else if (active.has("htmlComment")) {
        uniform = !uniform || uniform.has("comment") ? new Set(["comment"]) : new Set()
      } else if (!active.has("marker") && (until > from || active.size || range.empty || range.from === row.to || trailing || left)) {
        if (!uniform) uniform = new Set(active.keys())
        else for (const style of uniform) if (!active.has(style)) uniform.delete(style)
      }
      at = until
    }
  }
  const checked = uniform ?? new Set<string>()
  if (checked.has("highlight")) checked.add("highlight" + color)
  if (heading !== -1) checked.add(heading ? "heading" + heading : "body")
  return checked
}
