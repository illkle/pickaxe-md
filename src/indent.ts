import type { Line, Range } from "@codemirror/state"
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
  ".cm-lp-partial-indent": { paddingInlineStart: "1em" },
})

// Only the initial prefix is outdented. Further visual lines start where
// the label starts. In a quote a list marker is ordinary, proportional text.
export function continuationIndent(line: Line, tree: Tree, ranges: Range<Decoration>[], source = false) {
  const match = /^[ \t>]+/.exec(line.text)
  if (!match || match[0].length === line.length) return
  const prefix = match[0], pos = line.from + prefix.length
  let quote = false, item = false
  for (let n: SyntaxNode | null = tree.resolve(pos, 1); n; n = n.parent) {
    if (n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "HTMLBlock" || n.name === "NoteDefinition") return
    if (n.name === "Blockquote") quote = true
    if (n.name === "ListItem") {
      if (n.from === pos && !prefix.includes(">")) return
      item = n.from < line.from
    }
  }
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
  } else if (item) {
    const { full } = indentParts(prefix)
    if (!source && full.length < prefix.length) {
      ranges.push(Decoration.mark({ class: "cm-lp-partial-indent" }).range(line.from + full.length, pos))
      hang = "calc(" + hang + " + 1em)"
    }
  }
  ranges.push(Decoration.line({ attributes: {
    class: "cm-lp-hanging" + (item ? " cm-lp-list-continuation" : ""), style: "--cm-lp-hang:" + hang,
  } }).range(line.from))
}
