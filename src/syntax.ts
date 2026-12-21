import { commentLines } from "./comment-lines.js"
import { definitionBody, definitionText } from "./definition.js"
import { reading } from "./reading-syntax.js"
import { addressEnd } from "./inline-tokens.js"
import { outdent } from "./list-margin.js"
import { longCode } from "./long-code.js"
import { parser, InlineContext, Strikethrough, TaskList, type BlockContext, type Line, type MarkdownConfig, type MarkdownExtension, type MarkdownParser } from "@lezer/markdown"
import { singleLineHeadings } from "./setext.js"
import { formattingRuns } from "./inline-runs.js"
import { flowTags, htmlTag, textTags } from "./html-tags.js"

const highlight = { resolve: "Highlight", mark: "HighlightMark" }
const openingTag = /^<([a-z][\w-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/i
const definition = /^\[(?![\[\^])([^\]\n]+)\]:/

// An HTML element can start after ordinary Markdown and close on a
// later line. Let Lezer reject escaped tags, code and link destinations
// before switching to block parsing. Complete inline pairs stay inline.
function openElement(cx: BlockContext, raw: string) {
  if (raw.includes("|") || definition.test(raw)) return
  const stack: { tag: string, at: number }[] = []
  for (const token of cx.parser.parseInline(raw, 0)) {
    if (cx.parser.nodeSet.types[token.type].name !== "HTMLTag") continue
    const tag = htmlTag(raw.slice(token.from, token.to))
    if (!tag?.depth) continue
    if (tag.depth < 0) {
      if (stack.pop()?.tag !== tag.name) stack.length = 0
    } else stack.push({ tag: tag.name, at: token.from })
  }
  const first = stack[0]
  if (!first?.at || !flowTags.has(first.tag) && !textTags.has(first.tag)) return
  return first
}

function parseElement(cx: BlockContext, line: Line, tag: string, offset = 0) {
  const from = cx.lineStart + line.pos + offset, markers = []
  // A quoted opener may be followed by raw, unprefixed HTML lines.
  // Keep the entire element literal until its closing tag.
  const prefix = cx.parentType().name === "Blockquote" ? 0 : line.markers.length
  // Keep blank lines, embedded Markdown and quoted attribute values
  // literal. Only a matching outer closer resumes Markdown parsing.
  const tokens = /<\/?([a-z][\w-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi
  let open = 0, to = from
  do {
    if (line.markers.length < prefix) break
    if (to !== from) markers.push(...line.markers)
    const pos = line.pos + (to === from ? offset : 0)
    const text = line.text.slice(pos)
    to = cx.lineStart + line.text.length
    for (const token of text.matchAll(tokens)) {
      if (token[1].toLowerCase() !== tag || token[0].endsWith("/>")) continue
      open += token[0][1] === "/" ? -1 : 1
      if (open !== 0) continue
      const end = cx.lineStart + pos + token.index + token[0].length
      const block = cx.elt("HTMLBlock", from, end, markers)
      if (end === to) cx.addElement(block)
      else cx.addElement(cx.elt("Paragraph", from, to, [
        block, ...cx.parser.parseInline(line.text.slice(end - cx.lineStart), end),
      ]))
      cx.nextLine()
      return true
    }
  } while (cx.nextLine())
  cx.addElement(cx.elt("HTMLBlock", from, to, markers))
  return true
}

// Inline comments can continue across paragraph boundaries. Ask the same
// inline parser which marker opens a comment so escaped % and code spans
// cannot change the interpretation of the rest of the document.
function openComment(cx: BlockContext, line: Line) {
  const { text, pos } = line
  if (!text.includes("%%", pos) || text.startsWith("%%%", pos) && cx.parentType(0).prop(reading)) return -1
  const elements = cx.parser.parseInline(text.slice(pos), pos)
  const last = elements[elements.length - 1]
  return last && cx.parser.nodeSet.types[last.type].name === "InlineComment" &&
    text.indexOf("%%", last.from + 2) === -1 ? last.from : -1
}
const tag = /#[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d_-]+(?:\/[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d_-]+)*/uy

const lastAt = new WeakMap<object, number>()
const breaks = new WeakMap<InlineContext, number>()
// In a quoted paragraph a run of backticks is ordinary punctuation.
// Parse the text between runs normally, including any nested formatting.
const quoted = new WeakMap<MarkdownParser, MarkdownParser>()
function quotedParagraph(cx: BlockContext) {
  if (cx.parentType(0).prop(reading)) return false
  for (let i = 1; i < cx.depth; i++) if (cx.parentType(i).name === "Blockquote") return true
  return false
}
function quoteGrammar(base: MarkdownParser) {
  let grammar = quoted.get(base)
  if (!grammar) {
    grammar = base.configure({ parseInline: [{
      name: "LiteralTicks", before: "OpenCode",
      parse(cx, ch, pos) {
        if (ch !== 96 || cx.char(pos + 1) !== 96) return -1
        let end = pos + 2
        while (cx.char(end) === 96) end++
        return cx.addElement(cx.elt("LiteralRun", pos, end))
      },
    }] })
    quoted.set(base, grammar)
  }
  return grammar
}

const syntax: MarkdownConfig = {
  defineNodes: ["Highlight", "HighlightMark", "Hashtag", "InlineComment", "OpenCode",
    "OpenStrong", "OpenItalic", "OpenStrike", "OpenHighlight", "OpenMark", "LiteralRun", "OpenLink",
    { name: "BlockComment", block: true }, { name: "CommentGroup", block: true }],
  parseInline: [{
    // A standalone [] is one punctuation token. Leave a following
    // destination or reference to the regular link parser.
    name: "EmptyLabel", before: "Link",
    parse(cx, ch, pos) {
      if (ch !== 91 || cx.char(pos + 1) !== 93 || cx.char(pos + 2) === 40 || cx.char(pos + 2) === 91 || cx.hasOpenLink) return -1
      return cx.addElement(cx.elt("LinkMark", pos, pos + 2))
    },
  }, {
    // A link in the editor cannot consume the next line. Let Lezer
    // parse each fragment independently if a closing bracket arrives
    // after a line break. Delimiters in code and escapes stay protected.
    name: "LineLinks", before: "LinkEnd",
    parse(cx, ch, pos) {
      if (ch !== 93) return -1
      let last = breaks.get(cx)
      if (last == null) breaks.set(cx, last = cx.text.lastIndexOf("\n") + cx.offset)
      if (last < cx.offset) return -1
      const index = cx.findOpeningDelimiter(InlineContext.linkStart)
      if (index == null) return -1
      const open = cx.getDelimiterAt(index)!
      if (open.from > last) return -1
      const newline = cx.text.indexOf("\n", open.to - cx.offset) + cx.offset
      if (newline > pos) {
        const next = cx.char(pos + 1)
        if (next !== 40 && next !== 91) return -1
        const close = cx.text.indexOf(next === 40 ? ")" : "]", pos + 2 - cx.offset)
        if (close < 0 || close + cx.offset < newline) return -1
      }
      if ((cx.findOpeningDelimiter(InlineContext.imageStart) ?? -1) > index) return -1
      const mark = cx.elt("LinkMark", open.from, open.to)
      const content = cx.takeContent(index)
      if (newline > pos)
        return cx.addElement(cx.elt("Link", open.from, pos + 1, [mark, ...content, cx.elt("LinkMark", pos, pos + 1)]))
      cx.addElement(cx.elt("OpenLink", open.from, newline,
        [mark, ...cx.parser.parseInline(cx.slice(open.to, newline), open.to)]))
      let from = newline + 1
      for (const line of cx.slice(from, pos + 1).split("\n")) {
        for (const token of cx.parser.parseInline(line, from)) cx.addElement(token)
        from += line.length + 1
      }
      return pos + 1
    },
  }, {
    name: "OpenHTMLComment", before: "HTMLTag",
    parse(cx, ch, pos) {
      if (ch !== 60 || cx.slice(pos, pos + 4) !== "<!--" ||
          cx.text.indexOf("-->", pos + 4 - cx.offset) !== -1) return -1
      return cx.addElement(cx.elt("Comment", pos, cx.end))
    },
  }, {
    // Single and double backticks stop at a line break. Longer inline
    // runs remain literal across the continuation lines of a paragraph.
    name: "OpenCode", before: "InlineCode",
    parse(cx, ch, pos) {
      if (ch !== 96 || cx.hasOpenLink) return -1
      let end = pos + 1
      while (cx.char(end) === ch) end++
      const newline = cx.text.indexOf("\n", end - cx.offset)
      const to = newline < 0 || end - pos >= 3 ? cx.end : cx.offset + newline
      for (let cursor = end; cursor < to;) {
        if (cx.char(cursor) !== ch) { cursor++; continue }
        const start = cursor++
        while (cx.char(cursor) === ch) cursor++
        if (cursor - start === end - pos) return -1
      }
      return cx.addElement(cx.elt("OpenCode", pos, to, [cx.elt("OpenMark", pos, end)]))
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
  }, {
    name: "BareAddress",
    parse(cx, _ch, pos) {
      const start = pos - cx.offset
      const prev = cx.text[start - 1]
      // An adjacent rendered link or code span is also a token boundary.
      if (prev && !/[\s!("'_*~^|=:<>\\\]`]/.test(prev) &&
          !(prev === ")" && cx.text.lastIndexOf("](", start - 1) >= 0)) return -1
      let at = lastAt.get(cx)
      if (at == null) lastAt.set(cx, at = cx.text.lastIndexOf("@"))
      const end = addressEnd(cx.text, start, at > start)
      if (end < 0 || cx.hasOpenLink) return -1
      return cx.addElement(cx.elt("URL", pos, end + cx.offset))
    },
  }],
  parseBlock: [singleLineHeadings, {
    name: "QuotedParagraph", after: "TaskList",
    leaf(cx) {
      if (!quotedParagraph(cx)) return null
      return {
        nextLine: () => false,
        finish(cx, leaf) {
          if (!leaf.content.includes("``")) return false
          const body = quoteGrammar(cx.parser).parseInline(leaf.content, leaf.start)
          cx.addLeafElement(leaf, cx.elt("Paragraph", leaf.start, leaf.start + leaf.content.length, body))
          return true
        },
      }
    },
  }, {
    // A tilde run after a bullet in a quote acts as an inline strike
    // opener. The same run at the quote margin is a code fence.
    name: "QuotedTildes", before: "FencedCode",
    parse(cx, line) {
      if (line.next !== 126 || cx.parentType().name !== "ListItem" || cx.parentType(0).prop(reading) ||
          !line.text.slice(0, line.pos).includes(">")) return false
      const content = line.text.slice(line.pos)
      if (!/^~{3,}[^~\s]/.test(content)) return false
      const from = cx.lineStart + line.pos
      cx.addElement(cx.elt("Paragraph", from, from + content.length, cx.parser.parseInline(content, from)))
      cx.nextLine()
      return true
    },
  }, {
    // A long backtick span can continue after a blank line. Only join
    // plain prose, leaving headings, lists and other blocks to Lezer.
    name: "LongInlineCode",
    parse(cx, line) {
      if (cx.parentType().name !== "Document" || !line.text.includes("```", line.pos + 1)) return false
      const start = cx.lineStart + line.pos, first = line.text.slice(line.pos)
      if (first.startsWith("`") || first.startsWith("|") || definition.test(first)) return false
      const last = cx.parser.parseInline(first, start).at(-1)
      if (!last || cx.parser.nodeSet.types[last.type].name !== "OpenCode") return false
      const width = /^`+/.exec(first.slice(last.from - start))![0].length
      return width >= 3 && longCode(cx, line, width)
    },
  }, {
    // Five or more spaces after a bullet are part of the list marker
    // in the editor. CommonMark instead starts indented code there.
    name: "WideLabel", before: "BulletList",
    parse(cx, line) {
      if (cx.parentType(0).prop(reading)) return false
      const mark = /^(?:[-+*]|\d{1,9}[.)])(?=[ \t])/.exec(line.text.slice(line.pos))?.[0]
      if (!mark) return false
      const end = line.pos + mark.length, content = line.skipSpace(end)
      const width = line.countIndent(content)
      if (content === line.text.length || width - line.countIndent(end) < 5) return false
      const type = mark.length === 1 ? "BulletList" : "OrderedList"
      if (cx.parentType().name !== type) cx.startComposite(type, line.basePos, line.text.charCodeAt(end - 1))
      cx.startComposite("ListItem", line.basePos, width - line.baseIndent)
      cx.addElement(cx.elt("ListMark", cx.lineStart + line.pos, cx.lineStart + end))
      line.moveBase(content)
      return null
    },
  }, {
    // A paragraph may be followed directly by an explicitly numbered
    // item, including one whose first number isn't 1.
    name: "NumberedLine",
    endLeaf(cx, line) {
      return line.next >= 48 && line.next <= 57 && !cx.parentType(0).prop(reading) &&
        /^\d{1,9}[.)][ \t]/.test(line.text.slice(line.pos))
    },
  }, {
    name: "CommentTail", before: "ATXHeading",
    endLeaf(cx, line) {
      return !cx.parentType(0).prop(reading) && line.text.includes("<!--", line.pos) &&
        line.text.lastIndexOf("<!--") > line.text.lastIndexOf("-->")
    },
    parse(cx, line) {
      if (!line.text.includes("<!--", line.pos) || cx.parentType(0).prop(reading)) return false
      const first = line.text.slice(line.pos), from = cx.lineStart + line.pos
      if (!line.pos && /^\[(?!\[)[^\]]+\]:/.test(first) || openingTag.test(first) || first.startsWith("|")) return false
      const level = /^#{1,6}(?=[ \t])/.exec(first)?.[0].length
      if (level) return commentLines(cx, line, from + level + 1, {
        name: "ATXHeading" + level, from, marks: [cx.elt("HeaderMark", from, from + level)],
      })
      if (cx.parentType().name === "ListItem" && /^\[.\][ \t]/.test(first))
        return commentLines(cx, line, from + 3, { name: "Task", from, marks: [cx.elt("TaskMarker", from, from + 3)] })
      return commentLines(cx, line, from)
    },
  }, {
    // A closed block ends at its own closing tag. A following paragraph
    // remains Markdown, even when the separating line is just a quote
    // prefix. The optional HTML renderer still owns approval and cleanup.
    name: "ClosedHTML", before: "ATXHeading",
    endLeaf(cx, line) {
      if (line.next !== 60 || cx.parentType(0).prop(reading) || !/^(?:Blockquote|Document|ListItem)$/.test(cx.parentType().name)) return false
      const first = line.text.slice(line.pos), start = openingTag.exec(first)
      if (!start || start[0].endsWith("/>")) return false
      const name = start[1].toLowerCase()
      return textTags.has(name) && !first.toLowerCase().includes("</" + name + ">")
    },
    parse(cx, line) {
      if (line.next !== 60 || !/^(?:Blockquote|Document|ListItem)$/.test(cx.parentType().name)) return false
      const first = line.text.slice(line.pos)
      const start = openingTag.exec(first)
      if (!start) return false
      const tag = start[1].toLowerCase()
      const base = cx.lineStart + line.pos
      // A standalone HTML break must not capture the following paragraph.
      if (tag === "br" || tag === "hr" || tag === "wbr") {
        cx.addElement(cx.elt("Paragraph", base, base + first.length, cx.parser.parseInline(first, base)))
        cx.nextLine()
        return true
      }
      if (start[0].endsWith("/>") || !flowTags.has(tag) && (!textTags.has(tag) ||
          first.toLowerCase().includes("</" + tag + ">"))) return false
      return parseElement(cx, line, tag)
    },
  }, {
    // Only the source grammar splits a physical line here. A rendered
    // paragraph in a callout or table has a single inline text flow.
    name: "PrefixedHTML", before: "ATXHeading",
    endLeaf(cx, line) {
      return line.text.includes("<", line.pos + 1) && !cx.parentType(0).prop(reading) &&
        /^(?:Blockquote|Document|ListItem)$/.test(cx.parentType().name) &&
        !!openElement(cx, line.text.slice(line.pos))
    },
    parse(cx, line) {
      if (!line.text.includes("<", line.pos + 1) || !/^(?:Blockquote|Document|ListItem)$/.test(cx.parentType().name)) return false
      const first = line.text.slice(line.pos)
      const unmatched = openElement(cx, first)
      if (!unmatched) return false
      const base = cx.lineStart + line.pos, from = base + unmatched.at
      const level = /^#{1,6}(?=[ \t])/.exec(first)?.[0].length
      const before = first.slice(0, unmatched.at)
      if (level) cx.addElement(cx.elt("ATXHeading" + level, base, from, [
        cx.elt("HeaderMark", base, base + level),
        ...cx.parser.parseInline(before.slice(level + 1), base + level + 1),
      ]))
      else cx.addElement(cx.elt("Paragraph", base, from, cx.parser.parseInline(before, base)))
      return parseElement(cx, line, unmatched.tag, unmatched.at)
    },
  }, {
    // Keep an incomplete definition editable as a definition even while
    // its destination is being typed. Complete links use Lezer's parser.
    name: "OpenReference", after: "LinkReference",
    endLeaf(cx, line) { return line.pos === 0 && definition.test(line.text) && !cx.parentType(0).prop(reading) },
    parse(cx, line) {
      if (line.pos || cx.parentType(0).prop(reading)) return false
      const match = definition.exec(line.text)
      if (!match) return false
      const first = line.text
      // A reference destination can occupy the following line, even
      // with less than four spaces. Let the stock leaf parser validate
      // it and retain the original URL and optional title offsets.
      if (!first.slice(match[0].length).trim() && /^(?: {0,3}|[ \t]*<)(?:https?:\/\/|mailto:)/i.test(cx.peekLine())) return false
      const start = cx.lineStart, end = start + match[0].length
      const children = [cx.elt("LinkLabel", start, end - 1), cx.elt("LinkMark", end - 1, end)]
      if (first.includes("<!--") && commentLines(cx, line, end, { name: "LinkReference", from: start, marks: children })) return true
      // Keep Lezer's destination and title for link resolution. The
      // editor also accepts formatted text in place of a destination.
      const body = definitionText(cx, line, end)
      const reference = parser.parse(first).topNode.getChild("LinkReference")
      const url = reference?.getChild("URL")
      const value = url && first.slice(url.from, url.to)
      let skip = 0
      if (url && value) {
        const inline = /^[*_=~`%[!^]/.test(value) && addressEnd(value, 0, true) < 0 ?
          cx.parser.parseInline(value, start + url.from) : []
        children.push(cx.elt("URL", start + url.from, start + url.to, inline))
        const title = reference?.getChild("LinkTitle")
        if (title) children.push(cx.elt("LinkTitle", start + title.from, start + title.to))
        skip = first.length - match[0].length
      }
      if (!skip) children.push(...definitionBody(cx, body, end))
      else if (skip < body.length) children.push(...cx.parser.parseInline(body.slice(skip), end + skip))
      cx.addElement(cx.elt("LinkReference", start, end + body.length, children))
      return true
    },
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
        const before = line.text.slice(line.pos, open)
        if (cx.parentType().name === "ListItem" && /^\[.\][ \t]/.test(before)) {
          cx.addElement(cx.elt("Task", start, from, [cx.elt("TaskMarker", start, start + 3),
            ...cx.parser.parseInline(before.slice(3), start + 3)]))
        } else cx.addElement(cx.elt("Paragraph", start, from, cx.parser.parseInline(before, start)))
      }
      // Feed only the body back into Lezer, with offsets relative to the original
      // document. Keeping the two boundary markers outside prevents recursion.
      const body = [line.text.slice(open + 2)]
      function finish(to: number) {
        const content = cx.elt(cx.parser.parse(body.join("\n")), from + 2)
        cx.addElement(cx.elt("BlockComment", from, to, [content]))
      }
      while (cx.nextLine()) {
        outdent(cx, line)
        const close = line.text.indexOf("%%")
        const code = close === line.pos && line.indent >= line.baseIndent + 4 &&
          !body.at(-1)?.trim() && !cx.parentType(0).prop(reading)
        body.push(close < 0 ? line.text : line.text.slice(0, close))
        if (close < 0) continue
        const end = cx.lineStart + close + 2
        finish(end)
        const tail = line.text.slice(close + 2)
        // At the start of an indented paragraph the same %% can
        // close the comment and introduce a literal code token.
        if (code && tail.length) {
          const to = end + tail.length
          cx.addElement(cx.elt("CodeBlock", end, to, [cx.elt("CodeText", end, to)]))
        } else if (tail.trim()) {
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
          const grammar = block.content.includes("``") && quotedParagraph(context) ? quoteGrammar(context.parser) : context.parser
          context.addLeafElement(block, context.elt("Task", block.start, block.start + block.content.length, [
            context.elt("TaskMarker", block.start, end),
            ...grammar.parseInline(block.content.slice(size), end),
          ]))
          return true
        },
      }
    },
  }],
}

export const coreSyntax: MarkdownExtension = [TaskList, Strikethrough, syntax, formattingRuns]
