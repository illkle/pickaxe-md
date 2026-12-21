import type { Text } from "@codemirror/state"
import type { BlockContext, Line } from "@lezer/markdown"

// Definitions keep empty lines and exact indentation levels. A partial
// tab stop starts ordinary prose, even when it follows four spaces.
const continuation = /^(?:$|(?:\t|    )+(?:\S|$))/

export function definitionText(cx: BlockContext, line: Line, from: number) {
  const rows = [line.text.slice(from - cx.lineStart)]
  while (cx.nextLine() && continuation.test(line.text)) rows.push(line.text)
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
