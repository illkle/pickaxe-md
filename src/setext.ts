import type { BlockContext, BlockParser, Line } from "@lezer/markdown"

export const underline = /^ {0,3}(?:-{2,}|=+)[ \t]*$/

function heading(cx: BlockContext, line: Line, title: string, from: number) {
  const end = cx.lineStart + line.text.length
  const marker = cx.elt("HeaderMark", cx.lineStart + line.pos, cx.lineStart + line.text.trimEnd().length)
  const name = line.text.startsWith("=") ? "SetextHeading1" : "SetextHeading2"
  cx.addElement(cx.elt(name, from, end, [...cx.parser.parseInline(title, from), marker]))
  cx.nextLine()
  return true
}

// Setext promotes only the preceding physical line. Only '=' at
// column zero promotes it to a level-one heading.
export const singleLineHeadings: BlockParser = {
  name: "SingleLineHeadings", before: "BulletList",
  parse(cx, line) {
    // Until the space is typed, a bare '-' is text, neither a list
    // item nor an underline. It can itself be the title of a heading.
    if (line.text.length - line.pos > 10) return false
    const text = line.text.slice(line.pos)
    if (!/^(?:[-*+]|\d{1,9}[.)])$/.test(text)) return false
    const from = cx.lineStart + line.pos
    const top = cx.parentType().name === "Document"
    if (cx.nextLine() && top && underline.test(line.text)) return heading(cx, line, text, from)
    cx.addElement(cx.elt("Paragraph", from, from + text.length, cx.parser.parseInline(text, from)))
    return true
  },
  endLeaf(cx, line) {
    if (line.next !== 45 && line.next !== 61) return false
    const text = line.text.slice(line.pos)
    return /^-[ \t]*$/.test(text) || cx.parentType().name !== "Document" && underline.test(text)
  },
  leaf(cx) {
    if (cx.parentType().name !== "Document") return null
    return {
      nextLine(cx, line, leaf) {
        if ((line.next !== 45 && line.next !== 61) || !underline.test(line.text)) return false
        const split = leaf.content.lastIndexOf("\n")
        if (split >= 0) {
          const prefix = leaf.content.slice(0, split)
          cx.addElement(cx.elt("Paragraph", leaf.start, leaf.start + split, cx.parser.parseInline(prefix, leaf.start)))
        }
        const title = leaf.content.slice(split + 1).trimStart()
        return heading(cx, line, title, leaf.start + leaf.content.length - title.length)
      },
      finish: () => false,
    }
  },
}
