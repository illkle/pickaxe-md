import { countColumn, type Line, type Range, type Text } from "@codemirror/state"
import { Decoration, EditorView } from "@codemirror/view"
import type { SyntaxNode, Tree } from "@lezer/common"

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

export function indentWidth(text: string) {
  const { full, tabs, spaces } = indentParts(text)
  const rest = text.slice(full.length).replaceAll("\t", "    ").length
  return `calc(${tabs} * var(--cm-lp-tab, 2.25em) + ${spaces} * var(--cm-lp-group, 1.048em) + ${rest} * .262em)`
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
  ".cm-line:is(.cm-lp-list-line,.cm-lp-raw-item,.cm-lp-list-continuation) .cm-lp-indent": {
    tabSize: "var(--cm-lp-group)",
  },
  ".cm-lp-partial-indent": { paddingInlineStart: "1em" },
})

// Lezer may keep lazy text in the same list paragraph even when its
// indentation ends the visible list. Check each intervening row once.
const continuation = new WeakMap<Text, Map<number, { through: number, ended: boolean }>>()
function continues(doc: Text, parent: Line, line: Line, width: number) {
  if (line.number <= parent.number + 1) return true
  let cache = continuation.get(doc)
  if (!cache) continuation.set(doc, cache = new Map())
  const key = parent.from + width
  let progress = cache.get(key)
  if (!progress) cache.set(key, progress = { through: parent.number, ended: false })
  while (!progress.ended && progress.through < line.number - 1) {
    const row = doc.line(progress.through + 1)
    if (row.text.trim() && countColumn(/^[ \t]*/.exec(row.text)![0], 4) < width) progress.ended = true
    else progress.through++
  }
  return progress.through >= line.number - 1
}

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
  const prefix = match[0], blank = prefix.length === line.length
  if (blank && (prefix.length < 2 || prefix.includes(">"))) return
  const pos = blank ? previousPosition(doc, line) : line.from + prefix.length
  let quote = false, item = false
  const leading = /^[ \t]*/.exec(prefix)![0]
  for (let n: SyntaxNode | null = tree.resolve(pos, blank ? -1 : 1); n; n = n.parent) {
    if (n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "HTMLBlock" || n.name === "NoteDefinition") return
    if (n.name === "Blockquote") { quote = true; if (n.from < line.from) item = false }
    if (!item && n.name === "ListItem") {
      const mark = n.getChild("ListMark")
      if (!mark) continue
      if (mark.from >= line.from && !prefix.includes(">")) return
      // Only a continuation aligned with the label gets the extra
      // list padding. A checkbox is part of the label for this purpose.
      const parent = doc.lineAt(mark.from)
      const width = mark.to - parent.from + 1
      item = mark.from < line.from && leading.length >= width && continues(doc, parent, line, width) &&
        (!quote || line.text.startsWith(leading + ">") && n.getChild("Blockquote")?.from === line.from + leading.length)
    }
  }
  if (blank && !item) return
  let hang = indentWidth(prefix)
  if (prefix.includes(">")) {
    if (!quote) return
    const bars = prefix.split(">").length - 1
    const after = line.text.slice(prefix.length)
    const marker = /^(?:[-*+]|\d+[.)]) (?:\[(.)\] )?/.exec(after)
    let em = bars * .61 + (prefix.length - bars) * .262
    if (marker) {
      const number = /^\d+/.exec(after)?.[0]
      if (number) em += .54 + number.length * .585 - (number.match(/1/g)?.length ?? 0) * .14
      else em += after[0] === "+" ? .87 : .71
      if (marker[1]) em += /[ \/]/.test(marker[1]) ? 1.25 : 1.49
    }
    hang = em + "em"
  }
  if (item) {
    const { full } = indentParts(leading)
    if (!source && full.length < leading.length) {
      ranges.push(Decoration.mark({ class: "cm-lp-partial-indent" }).range(line.from + full.length, line.from + leading.length))
      hang = "calc(" + hang + " + 1em)"
    }
  }
  ranges.push(Decoration.line({ attributes: {
    class: "cm-lp-hanging" + (item ? " cm-lp-list-continuation" : ""), style: "--cm-lp-hang:" + hang,
  } }).range(line.from))
}
