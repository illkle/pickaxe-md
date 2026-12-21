import { TreeFragment, type Input, type Parser } from "@lezer/common"
import type { MarkdownConfig } from "@lezer/markdown"
import { reading } from "./reading-syntax.js"
import { underline } from "./setext.js"

// An indented code block can start after a blank, a heading, or a
// closing fence. After other blocks, indentation belongs to the prose.
// Remember the input through Lezer's public wrapper, including when a
// partial parse resumes from a previously parsed document fragment.
function previousLine(input: Input, pos: number) {
  const end = pos - 1
  let size = 128
  for (;;) {
    const start = Math.max(0, end - size)
    const raw = input.read(start, end)
    const newline = raw.lastIndexOf("\n")
    if (newline >= 0 || !start) return raw.slice(newline + 1)
    size *= 2
  }
}

const atx = /^ {0,3}#{1,6}(?: |$)/
function canStartCode(input: Input, pos: number) {
  const previous = previousLine(input, pos)
  if (!previous.trim() || atx.test(previous) || /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/.test(previous)) return true
  if (!underline.test(previous) || previous.length + 1 === pos) return false
  // Distinguish a Setext underline from a standalone horizontal rule.
  const title = previousLine(input, pos - previous.length - 1)
  return !!title.trim() && !atx.test(title) &&
    !/^(?: {4}|\t| {0,3}(?:>|(?:[-*+]|\d+[.)])[ \t]|\[[^\]]+\]:|([-*_])(?:[ \t]*\1){2,}[ \t]*$))/.test(title)
}

// An edit on a title can change whether indentation after its underline
// starts code. Reparse those two line boundaries before reusing blocks.
function afterEdit(input: Input, fragment: TreeFragment) {
  if (!fragment.openStart) return fragment
  let pos = fragment.from
  for (let lines = 0; lines < 2 && pos < fragment.to; ) {
    const chunk = input.chunk(pos)
    if (!chunk) break
    const newline = chunk.indexOf("\n")
    pos += newline < 0 ? chunk.length : newline + 1
    if (newline >= 0) lines++
  }
  return new TreeFragment(Math.min(pos, fragment.to), fragment.to, fragment.tree, fragment.offset, true, fragment.openEnd)
}

export function indentedCode(parser: () => Parser): MarkdownConfig {
  let activeInput: Input | undefined
  const adjusted = new WeakSet<readonly TreeFragment[]>()
  return {
    wrap(parse, input, fragments, ranges) {
      if (fragments.length && !adjusted.has(fragments) && fragments.some(f => f.openStart)) {
        const blocks = fragments.map(f => afterEdit(input, f)).filter(f => f.from < f.to)
        adjusted.add(blocks)
        return parser().createParse(input, blocks, ranges)
      }
      // Lezer can pass us a mixed-language wrapper rather than the
      // BlockContext itself. Keep the input only for one synchronous
      // parse step. A nested Markdown parse restores its caller's input.
      return {
        get parsedPos() { return parse.parsedPos },
        get stoppedAt() { return parse.stoppedAt },
        stopAt(pos) { parse.stopAt(pos) },
        advance() {
          const previous = activeInput
          activeInput = ranges.length === 1 && ranges[0].from === 0 ? input : undefined
          try { return parse.advance() } finally { activeInput = previous }
        },
      }
    },
    parseBlock: [{
      name: "IndentedProse", before: "IndentedCode",
      parse(cx, line) {
        if (line.indent < 4 || !cx.lineStart || cx.parentType().name !== "Document" || cx.parentType(0).prop(reading)) return false
        if (!activeInput || canStartCode(activeInput, cx.lineStart)) return false
        const start = cx.lineStart + line.pos
        const rows = [line.text.slice(line.pos)]
        while (cx.nextLine() && line.indent >= 4 && line.pos < line.text.length) rows.push(line.text)
        const content = rows.join("\n")
        cx.addElement(cx.elt("Paragraph", start, start + content.length, cx.parser.parseInline(content, start)))
        return true
      },
    }],
  }
}
