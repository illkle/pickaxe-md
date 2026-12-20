import { Autolink, Strikethrough, TaskList, type MarkdownConfig, type MarkdownExtension } from "@lezer/markdown"

const highlight = { resolve: "Highlight", mark: "HighlightMark" }
const tag = /#[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d_-]+(?:\/[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d_-]+)*/uy

const syntax: MarkdownConfig = {
  defineNodes: ["Highlight", "HighlightMark", "Hashtag", "InlineComment",
    { name: "BlockComment", block: true }],
  parseInline: [{
    name: "Highlight",
    parse(cx, ch, pos) {
      if (ch !== 61 || cx.char(pos + 1) !== 61) return -1
      return cx.addDelimiter(highlight, pos, pos + 2,
        !/\s/.test(cx.slice(pos + 2, pos + 3)), pos > cx.offset && !/\s/.test(cx.slice(pos - 1, pos)))
    },
  }, {
    name: "InlineComment",
    parse(cx, ch, pos) {
      if (ch !== 37 || cx.char(pos + 1) !== 37) return -1
      const end = cx.text.indexOf("%%", pos + 2 - cx.offset)
      if (end < 0 || cx.slice(pos, end + cx.offset).includes("\n")) return -1
      const content = cx.parser.parseInline(cx.slice(pos + 2, end + cx.offset), pos + 2)
      return cx.addElement(cx.elt("InlineComment", pos, end + cx.offset + 2, content))
    },
  }, {
    name: "Hashtag",
    parse(cx, ch, pos) {
      if (ch !== 35 || cx.hasOpenLink) return -1
      if (pos > cx.offset && !/[\s([{"'“]/.test(cx.slice(pos - 1, pos))) return -1
      tag.lastIndex = pos - cx.offset
      const match = tag.exec(cx.text)
      if (!match || /^#\p{N}+$/u.test(match[0])) return -1
      return cx.addElement(cx.elt("Hashtag", pos, pos + match[0].length))
    },
  }],
  parseBlock: [{
    name: "BlockComment",
    endLeaf(_cx, line) {
      return line.text.startsWith("%%", line.pos) && line.text.indexOf("%%", line.pos + 2) < 0
    },
    parse(cx, line) {
      if (!line.text.startsWith("%%", line.pos) || line.text.indexOf("%%", line.pos + 2) >= 0) return false
      const from = cx.lineStart + line.pos
      // Feed only the body back into Lezer, with offsets relative to the original
      // document. Keeping the two boundary markers outside prevents recursion.
      const body = [line.text.slice(line.pos + 2)]
      function finish(to: number) {
        const content = cx.elt(cx.parser.parse(body.join("\n")), from + 2)
        cx.addElement(cx.elt("BlockComment", from, to, [content]))
      }
      while (cx.nextLine()) {
        const close = line.text.indexOf("%%")
        body.push(close < 0 ? line.text : line.text.slice(0, close))
        if (close < 0) continue
        const end = cx.lineStart + close + 2
        finish(end)
        const tail = line.text.slice(close + 2)
        if (tail.trim()) {
          cx.addElement(cx.elt("Paragraph", end, end + tail.length, cx.parser.parseInline(tail, end)))
        }
        cx.nextLine()
        return true
      }
      finish(cx.prevLineEnd())
      return true
    },
  }, {
    // Reuse the Task and TaskMarker node types, including for non-BMP status symbols.
    name: "TaskStatus",
    before: "TaskList",
    leaf(cx, leaf) {
      if (cx.parentType().name !== "ListItem") return null
      const marker = /^\[.\](?=[ \t]|$)/u.exec(leaf.content)
      if (!marker) return null
      const size = marker[0].length
      return {
        nextLine: () => false,
        finish(context, block) {
          const end = block.start + size
          context.addLeafElement(block, context.elt("Task", block.start, block.start + block.content.length, [
            context.elt("TaskMarker", block.start, end),
            ...context.parser.parseInline(block.content.slice(size), end),
          ]))
          return true
        },
      }
    },
  }],
}

export const coreSyntax: MarkdownExtension = [TaskList, Strikethrough, Autolink, syntax]
