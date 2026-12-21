import type { Line, Range, Text } from "@codemirror/state"
import { Decoration, EditorView } from "@codemirror/view"
import type { SyntaxNode, Tree } from "@lezer/common"
import { continues, listStart, quoteStart } from "./line-context.js"

// In the editor a tab or a complete group of four spaces occupies one
// guide interval. The last one to three spaces keep their normal width.
// Keep the original text so every space still has its own cursor position.
const group = /^(?:\t|    )+/
export function indentParts(text: string) {
  const full = group.exec(text)?.[0] ?? ""
  const tabs = full.split("\t").length - 1
  const spaces = (full.length - tabs) / 4
  return { full, tabs, spaces, depth: spaces + tabs }
}

// A tab after one to three spaces reaches the next text tab stop.
// It doesn't create a guide, but a full group following it still can.
export function indentLayout(text: string, guide?: (start: number, end: number, depth: number) => void) {
  let tabs = 0, groups = 0, partial = 0, rest = 0, beforeTab = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === " ") {
      if (++rest < 4) continue
      guide?.(i - 3, i + 1, tabs + groups)
      groups++
    } else if (text[i] === "\t") {
      if (rest) partial++
      else {
        guide?.(i, i + 1, tabs + groups)
        tabs++
      }
    } else break
    beforeTab = text[i] === "\t" ? rest : 0
    rest = 0
  }
  return { tabs, groups, partial, rest, beforeTab, depth: tabs + groups }
}

export function indentWidth(text: string, list = false) {
  const { tabs, groups, partial, rest } = indentLayout(text)
  const width = tabs + partial * (list ? 1 : .5)
  return `calc(${width} * var(--cm-lp-tab, 2.25em) + ${groups} * var(--cm-lp-group, 1.048em) + ${rest} * .262em)`
}

export function markerWidth(marker: string, task: boolean, source: boolean, active: boolean) {
  const number = /^\d+/.exec(marker)
  const width = number ? number[0].length + "ch + .51em" : marker === "+" ? ".87em" : ".71em"
  const bullet = !source && !active && task && !number ? "0px" : width + (source ? "" : " + .75em")
  return bullet + (task ? active || source ? " + 2.07em" : " + 1.93em" : "")
}

export const hangingTheme = EditorView.baseTheme({
  ".cm-line.cm-lp-hanging": {
    "--cm-lp-wrap": "var(--cm-lp-hang)",
    paddingInlineStart: "calc(6px + var(--cm-lp-wrap))", paddingInlineEnd: "2px", textIndent: "calc(-1 * var(--cm-lp-wrap))",
  },
  "@supports (width: round(down, 1em, 1px))": {
    ".cm-line.cm-lp-hanging": { "--cm-lp-wrap": "round(down, var(--cm-lp-hang), 1px)" },
  },
  ".cm-lp-list-continuation": { paddingBlockEnd: ".075em" },
  ".cm-line:is(.cm-lp-list-line,.cm-lp-list-continuation)": { tabSize: "var(--cm-lp-tab,2.25em)" },
  ".cm-lp-mixed-indent": { display: "inline-block", textIndent: "0", whiteSpace: "pre" },
  ".cm-line:is(.cm-lp-list-line,.cm-lp-raw-item,.cm-lp-list-continuation) .cm-lp-indent": {
    tabSize: "var(--cm-lp-group)",
  },
  ".cm-lp-partial-indent": { paddingInlineStart: "1em" },
})

// A trailing blank line is often outside the parsed ListItem even
// though typing on it still continues that item. Resolve from the
// last nonblank line, caching runs of blanks as the viewport changes.
const previousText = new WeakMap<Text, Map<number, number>>()
function previousPosition(doc: Text, line: Line) {
  let index = previousText.get(doc)
  if (!index) previousText.set(doc, index = new Map())
  let number = line.number, pos = 0
  while (number > 1) {
    const cached = index.get(number)
    if (cached != null) { pos = cached; break }
    const previous = doc.line(--number)
    if (previous.text.trim()) { pos = previous.to; break }
  }
  for (let i = number + 1; i <= line.number; i++) index.set(i, pos)
  return pos
}

// Only the initial prefix is outdented. Further visual lines start where
// the label starts. In a quote a list marker is ordinary, proportional text.
export function continuationIndent(line: Line, tree: Tree, ranges: Range<Decoration>[], doc: Text, source = false) {
  const match = /^[ \t>]+/.exec(line.text)
  if (!match) return
  const prefix = match[0], blank = prefix.length === line.length && !prefix.includes(">")
  const pos = blank ? previousPosition(doc, line) : line.from + prefix.length
  let quote = false, item = false, nestedMarker = false, quotedCode = false, indentedCode = false
  const leading = /^[ \t]*/.exec(prefix)![0]
  for (let n: SyntaxNode | null = tree.resolve(pos, blank || pos === line.to ? -1 : 1); n; n = n.parent) {
    if (n.name === "QuotedCode") quotedCode = true
    if (n.name === "FencedCode") {
      if (n.parent?.name !== "Blockquote") return
      quotedCode = true
    }
    if (n.name === "HTMLBlock") return
    if (n.name === "CodeBlock") indentedCode = true
    if (n.name === "Blockquote" && quoteStart(doc, n)) {
      quote = true
      if (n.from < line.from) item = false
    }
    if (!item && n.name === "ListItem") {
      const mark = n.getChild("ListMark")
      if (!mark) continue
      if (mark.from >= line.from) {
        if (listStart(doc, mark)) return
        nestedMarker = true
      }
      // Only a continuation aligned with the label gets the extra
      // list padding. A checkbox is part of the label for this purpose.
      const parent = doc.lineAt(mark.from)
      const width = mark.to - parent.from + 1
      item = mark.from < line.from && leading.length >= width && continues(doc, parent, line, width, n) &&
        (!quote || line.text.startsWith(leading + ">") && n.getChild("Blockquote")?.from === line.from + leading.length)
    }
  }
  if (indentedCode && !item) return
  const bars = prefix.split(">").length - 1
  const rest = line.text.slice(prefix.length)
  const marker = /^(?:[-*+]|\d+[.)])[ \t](?:\[(.)\] )?/.exec(rest)
  // A marker too deep for a child item is prose. Its indentation is
  // still an independent tab context within the surrounding list.
  if (marker && !indentedCode && (item || nestedMarker) && !bars) {
    item = false
    if (leading.includes("\t"))
      ranges.push(Decoration.mark({ class: "cm-lp-mixed-indent" }).range(line.from, line.from + leading.length))
  }
  let hang = indentWidth(leading, item)
  if (bars || marker) {
    // A deeply indented list marker continuing a paragraph contributes
    // to the wrap offset, even when it is ordinary, unstyled text.
    let em = bars * .61 + (prefix.length - leading.length - bars) * .262
    if (quotedCode) em += .2625
    if (marker) {
      const number = /^\d+/.exec(rest)?.[0]
      if (number) em += (rest[number.length] === ")" ? .65 : .53) + number.length * .585 - (number.match(/[17]/g)?.length ?? 0) * .14
      else em += rest[0] === "+" ? .87 : .71
      if (marker[1]) em += /[ \/]/.test(marker[1]) ? 1.25 : 1.49
    }
    hang = `calc(${hang} + ${em}em)`
  }
  if (item) {
    const { partial, rest, beforeTab } = indentLayout(leading)
    const end = line.from + leading.length
    if (partial) ranges.push(Decoration.mark({ class: "cm-lp-mixed-indent" }).range(line.from, end))
    const trailing = rest || beforeTab
    if (!source && trailing) {
      const to = rest ? end : end - 1
      ranges.push(Decoration.mark({ class: "cm-lp-partial-indent" }).range(to - trailing, to))
      if (rest) hang = "calc(" + hang + " + 1em)"
    }
  }
  if (indentedCode) {
    // Inside a list the indent keeps the list's tab stops and inset.
    // The code itself has no hanging indent when it wraps.
    ranges.push(Decoration.line({ class: "cm-lp-list-continuation" }).range(line.from))
    return
  }
  ranges.push(Decoration.line({ attributes: {
    class: "cm-lp-hanging" + (item ? " cm-lp-list-continuation" : ""), style: "--cm-lp-hang:" + hang,
  } }).range(line.from))
}
