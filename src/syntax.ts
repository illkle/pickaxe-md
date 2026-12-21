import { Autolink, Strikethrough, TaskList, type BlockContext, type Line, type MarkdownConfig, type MarkdownExtension } from "@lezer/markdown"

const highlight = { resolve: "Highlight", mark: "HighlightMark" }
const definition = /^\[(?![\[\^])([^\]\n]+)\]:/

// Inline comments can continue across paragraph boundaries. Ask the same
// inline parser which marker opens a comment so escaped % and code spans
// cannot change the interpretation of the rest of the document.
function openComment(cx: BlockContext, line: Line) {
  const { text, pos } = line
  if (!text.includes("%%", pos)) return -1
  const elements = cx.parser.parseInline(text.slice(pos), pos)
  const last = elements[elements.length - 1]
  return last && cx.parser.nodeSet.types[last.type].name === "InlineComment" &&
    text.indexOf("%%", last.from + 2) === -1 ? last.from : -1
}
const tag = /#[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d_-]+(?:\/[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d_-]+)*/uy

const syntax: MarkdownConfig = {
  defineNodes: ["Highlight", "HighlightMark", "Hashtag", "InlineComment", "OpenCode",
    "OpenStrong", "OpenItalic", "OpenBoth", "OpenStrike", "OpenHighlight", "OpenMark", "LiteralRun",
    { name: "BlockComment", block: true }],
  parseInline: [{
    // Code spans end at the line break even if another line has a matching
    // run. Protect the rest of the line while typing an unfinished span.
    name: "OpenCode", before: "InlineCode",
    parse(cx, ch, pos) {
      if (ch !== 96 || cx.hasOpenLink) return -1
      let end = pos + 1
      while (cx.char(end) === ch) end++
      const newline = cx.text.indexOf("\n", end - cx.offset)
      const to = newline < 0 ? cx.end : cx.offset + newline
      for (let cursor = end; cursor < to;) {
        if (cx.char(cursor) !== ch) { cursor++; continue }
        const start = cursor++
        while (cx.char(cursor) === ch) cursor++
        if (cursor - start === end - pos) return -1
      }
      return cx.addElement(cx.elt("OpenCode", pos, to, [cx.elt("OpenMark", pos, end)]))
    },
  }, {
    // A provisional span never consumes a possible matching delimiter.
    // Leave complete pairs, links and ambiguous runs to Lezer.
    name: "OpenFormatting", before: "Emphasis",
    parse(cx, ch, pos) {
      if (ch !== 42 && ch !== 95 && ch !== 61 && ch !== 126 || cx.hasOpenLink) return -1
      const start = pos - cx.offset, text = cx.text, char = text[start]
      if (text[start - 1] === char) return -1
      let end = start + 1
      while (text[end] === char) end++
      const size = end - start
      const emph = char === "*" || char === "_"
      // In Live Preview a run of three or more equals signs or tildes
      // forms one boundary. Keep an isolated run literal while typing.
      if (!emph && size >= 2) {
        const pair = char + char
        const close = text.indexOf(pair, end)
        const canOpen = end < text.length && !/\s/.test(text[end])
        if (!canOpen && size > 2 && !text.slice(0, start).includes(pair))
          return cx.addElement(cx.elt("LiteralRun", pos, cx.offset + end))
        if (canOpen && close > end && (size > 2 || text[close + 2] === char || /\s/.test(text[close - 1])) &&
            !/[`\\]/.test(text.slice(end, close))) {
          let finish = close + 2
          while (text[finish] === char) finish++
          const type = char === "=" ? "Highlight" : "Strikethrough"
          return cx.addElement(cx.elt(type, pos, cx.offset + finish, [
            cx.elt(type + "Mark", pos, cx.offset + end),
            ...cx.parser.parseInline(text.slice(end, close), cx.offset + end),
            cx.elt(type + "Mark", cx.offset + close, cx.offset + finish),
          ]))
        }
        if (size > 2 && canOpen && close < 0 && !text.slice(0, start).includes(pair))
          return cx.addElement(cx.elt(char === "=" ? "OpenHighlight" : "OpenStrike", pos, cx.end,
            [cx.elt("OpenMark", pos, cx.offset + end), ...cx.parser.parseInline(text.slice(end), cx.offset + end)]))
      }
      if (size > 3 || end === text.length || /\s/.test(text[end])) return -1
      if (!emph && size !== 2 || char === "_" && start && /[\p{L}\p{N}]/u.test(text[start - 1])) return -1
      const mark = text.slice(start, end)
      let next = text.indexOf(mark, end)
      while (next >= 0 && text[next - 1] === "\\") {
        let left = next - 1
        while (text[left - 1] === "\\") left--
        if ((next - left) % 2 === 0) break
        next = text.indexOf(mark, next + 1)
      }
      if (char === "_" && next >= 0 && /[\p{L}\p{N}]/u.test(text[next + size] ?? "")) next = -1
      if (next >= 0) {
        if (text.slice(next + size).trim() || !/\s/.test(text[next - 1])) return -1
        if (!emph) {
          const type = char === "=" ? "Highlight" : "Strikethrough"
          const last = cx.end - size
          return cx.addElement(cx.elt(type, pos, cx.end, [
            cx.elt(type + "Mark", pos, pos + size),
            ...cx.parser.parseInline(text.slice(end, next), pos + size),
            cx.elt(type + "Mark", last, cx.end),
          ]))
        }
      }
      if (start && !/\s/.test(text[start - 1])) {
        const earlier = text.lastIndexOf(mark, start - 1)
        if (earlier >= 0 && !/\s/.test(text[earlier + size])) return -1
      }
      const rest = text.slice(end)
      if (size === 3 && next < 0) {
        // "***a** b" leaves just the outer italic span open. As soon
        // as a second closing run appears, Lezer can match both spans.
        const close = text.indexOf(char, end)
        if (close > end && !/[\s\\]/.test(text[close - 1])) {
          const split = text[close + 1] === char ? 1 : 2
          if (text.indexOf(char.repeat(split), close + 3 - split) >= 0) return -1
          const nested = cx.parser.parseInline(text.slice(start + split), pos + split)
          return cx.addElement(cx.elt(split === 1 ? "OpenItalic" : "OpenStrong", pos, cx.end,
            [cx.elt("OpenMark", pos, pos + split), ...nested]))
        }
      }
      if (rest.includes("</") || /[*_~=]/.test(text.slice(0, start)) && /[*_~=]/.test(rest)) return -1
      const kind = !emph ? char === "=" ? "OpenHighlight" : "OpenStrike" :
        size === 3 ? "OpenBoth" : size === 2 ? "OpenStrong" : "OpenItalic"
      const content = cx.parser.parseInline(rest, pos + size)
      return cx.addElement(cx.elt(kind, pos, cx.end, [cx.elt("OpenMark", pos, pos + size), ...content]))
    },
  }, {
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
      const stop = end < 0 ? cx.end : end + cx.offset
      const content = cx.parser.parseInline(cx.slice(pos + 2, stop), pos + 2)
      return cx.addElement(cx.elt("InlineComment", pos, end < 0 ? stop : stop + 2, content))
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
    // A paragraph may be followed directly by an explicitly numbered
    // item, including one whose first number isn't 1.
    name: "NumberedLine",
    endLeaf(_cx, line) { return line.next >= 48 && line.next <= 57 && /^\d{1,9}[.)][ \t]/.test(line.text.slice(line.pos)) },
  }, {
    // A closed block ends at its own closing tag. A following paragraph
    // remains Markdown, even when the separating line is just a quote
    // prefix. The optional HTML renderer still owns approval and cleanup.
    name: "ClosedHTML", before: "HTMLBlock",
    parse(cx, line) {
      if (line.next !== 60 || !/^(?:Blockquote|Document)$/.test(cx.parentType().name)) return false
      const tag = /^<(div|p|section|article|blockquote|h[1-6]|ul|ol|table|details)(?=[\s>])/i.exec(line.text.slice(line.pos))
      if (!tag) return false
      const from = cx.lineStart + line.pos, markers = [], prefix = line.markers.length
      const tokens = new RegExp("</?" + tag[1] + "(?=[\\s>])", "ig")
      let open = 0, to = from
      do {
        if (line.markers.length < prefix || line.pos === line.text.length) break
        if (to !== from) markers.push(...line.markers)
        const text = line.text.slice(line.pos)
        for (const token of text.matchAll(tokens)) open += token[0][1] === "/" ? -1 : 1
        to = cx.lineStart + line.text.length
        if (open <= 0) { cx.nextLine(); break }
      } while (cx.nextLine())
      cx.addElement(cx.elt("HTMLBlock", from, to, markers))
      return true
    },
  }, {
    // Keep an incomplete definition editable as a definition even while
    // its destination is being typed. Complete links use Lezer's parser.
    name: "OpenReference", after: "LinkReference",
    endLeaf(_cx, line) { return line.pos === 0 && definition.test(line.text) },
    leaf(_cx, block) {
      const match = definition.exec(block.content)
      if (!match) return null
      return {
        nextLine: () => false,
        finish(cx, leaf) {
          const start = leaf.start, end = start + match[0].length
          cx.addLeafElement(leaf, cx.elt("LinkReference", start, start + leaf.content.length, [
            cx.elt("LinkLabel", start, end - 1), cx.elt("LinkMark", end - 1, end),
            ...cx.parser.parseInline(leaf.content.slice(match[0].length), end),
          ]))
          return true
        },
      }
    },
  }, {
    name: "BlockComment",
    endLeaf(cx, line) { return openComment(cx, line) >= 0 },
    parse(cx, line) {
      const open = openComment(cx, line)
      if (open < 0) return false
      const from = cx.lineStart + open
      if (open > line.pos) {
        const start = cx.lineStart + line.pos
        cx.addElement(cx.elt("Paragraph", start, from, cx.parser.parseInline(line.text.slice(line.pos, open), start)))
      }
      // Feed only the body back into Lezer, with offsets relative to the original
      // document. Keeping the two boundary markers outside prevents recursion.
      const body = [line.text.slice(open + 2)]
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
    // The marker needs one UTF-16 code unit and a separating space or tab.
    name: "TaskStatus",
    before: "TaskList",
    leaf(cx, leaf) {
      if (cx.parentType().name !== "ListItem") return null
      const marker = /^\[.\](?=[ \t])/.exec(leaf.content)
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
