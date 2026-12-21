import type { Text } from "@codemirror/state"
import type { BlockContext, Line } from "@lezer/markdown"

// Definitions keep empty lines and exact indentation levels. A partial
// tab stop starts ordinary prose, even when it follows four spaces.
export const definitionContinuation = /^(?:$|(?:\t|    )+(?:\S|$))/

export function definitionText(cx: BlockContext, line: Line, from: number) {
  const rows = [line.text.slice(from - cx.lineStart)]
  while (cx.nextLine() && definitionContinuation.test(line.text)) rows.push(line.text)
  // Empty separators inherit the line style, but deleting or copying
  // a definition must leave its trailing paragraph breaks alone.
  while (rows.length > 1 && !rows.at(-1)) rows.pop()
  return rows.join("\n")
}

export function lastDefinitionLine(doc: Text, pos: number) {
  let number = doc.lineAt(pos).number
  while (number < doc.lines && !doc.line(number + 1).length) number++
  return number
}

// With an empty first line, a definition can start its body with a
// quote or a divider. Later indentation levels are just part of the text.
export function definitionBody(cx: BlockContext, raw: string, start: number) {
  const opening = /^[ \t]*\n[ \t]+/.exec(raw)
  if (!opening) return cx.parser.parseInline(raw, start)
  const offset = opening[0].length
  const rest = raw.slice(offset), from = start + offset
  const rule = /^([-*_])(?:[ \t]*\1){2,}[ \t]*(?=\n|$)/.exec(rest)
  if (rule) {
    const end = from + rule[0].length
    return [cx.elt("HorizontalRule", from, end), ...cx.parser.parseInline(rest.slice(end - from), end)]
  }
  if (!rest.startsWith(">")) return cx.parser.parseInline(raw, start)
  const prefix = /^(?:>[ \t]*)+/.exec(rest)![0]
  const blank = rest.indexOf("\n\n")
  const end = blank < 0 ? rest.length : blank
  const marks = Array.from(prefix.matchAll(/>/g), m => cx.elt("QuoteMark", from + m.index, from + m.index + 1))
  const body = cx.parser.parseInline(rest.slice(prefix.length, end), from + prefix.length)
  return [cx.elt("Blockquote", from, from + end, [...marks, ...body]),
    ...cx.parser.parseInline(rest.slice(end), from + end)]
}
