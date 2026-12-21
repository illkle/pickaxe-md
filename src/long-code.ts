import type { BlockContext, Line } from "@lezer/markdown"

const block = /^(?:`{3,}|~{3,}|#{1,6}(?:\s|$)|[-+*]\s|\d+[.)]\s|>|<|\||\[[^\]]+\]:|[-*_]{3,}\s*$)/

// A long backtick span can continue after a blank line. Stop before a
// new block, but allow a matching indented closer in indented prose.
export function longCode(cx: BlockContext, line: Line, width: number, indented = false) {
  const start = cx.lineStart + line.pos, lines = [line.text.slice(line.pos)]
  while (cx.nextLine()) {
    const text = line.text
    if ((!indented || line.indent < 4) && block.test(text.trimStart())) break
    lines.push(text)
    if (text.includes("`") && [...text.matchAll(/`+/g)].some(run => run[0].length === width)) {
      cx.nextLine()
      break
    }
  }
  while (lines.at(-1) === "") lines.pop()
  const content = lines.join("\n")
  cx.addElement(cx.elt("Paragraph", start, start + content.length, cx.parser.parseInline(content, start)))
  return true
}
