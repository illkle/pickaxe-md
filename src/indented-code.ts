import { TreeFragment, type Input, type Parser, type SyntaxNode } from "@lezer/common"
import type { BlockContext, Line, MarkdownConfig } from "@lezer/markdown"
import { indentColumns } from "./line-context.js"
import { listMargin, listParagraph } from "./list-margin.js"
import { longCode } from "./long-code.js"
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
  if (!previous.trim()) {
    // Whitespace immediately after an empty definition still starts its
    // body. A truly empty line is an ordinary block separator.
    if (!previous || previous.length + 1 === pos) return true
    const title = previousLine(input, pos - previous.length - 1)
    return !/^\[(?!\[)[^\]]+\]:[ \t]*$/.test(title)
  }
  if (atx.test(previous) || /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/.test(previous)) return true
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
    const chunk = input.chunk(pos).slice(0, fragment.to - pos)
    if (!chunk) break
    const newline = chunk.indexOf("\n")
    pos += newline < 0 ? chunk.length : newline + 1
    if (newline >= 0) lines++
  }
  // A new outdent can change the margin of every following paragraph
  // in this item. Later list items establish their own margins.
  for (let node: SyntaxNode | null = fragment.tree.resolve(fragment.from + fragment.offset, 1); node; node = node.parent) {
    if (node.name !== "ListItem") continue
    pos = Math.max(pos, node.to - fragment.offset)
    break
  }
  return new TreeFragment(Math.min(pos, fragment.to), fragment.to, fragment.tree, fragment.offset, true, fragment.openEnd)
}

// Lezer measures a tab to the next tab stop and can retain the outer
// list after a lazy row. Only handle the cases where these widths differ.
function listCode(cx: BlockContext, line: Line, minimum: number) {
  const from = cx.lineStart + line.pos
  let to = cx.lineStart + line.text.length
  while (cx.nextLine()) {
    if (line.pos === line.text.length) continue
    const indent = line.text.slice(0, line.pos)
    if (indent.trim() || indentColumns(indent) < minimum) break
    to = cx.lineStart + line.text.length
  }
  cx.addElement(cx.elt("CodeBlock", from, to, [cx.elt("CodeText", from, to)]))
  return true
}

// On the first line leaving code, the first token uses ordinary
// Markdown. A leading [[name]] or [^note] keeps its brackets, but the
// same text after even one ordinary character uses the host grammar.
function resumeMarkdown(cx: BlockContext, line: Line) {
  const raw = line.text.slice(line.pos)
  const label = /^\[(?:\[[^\]\n]*\]|\^[^\]\n]*)\](?!:)/.exec(raw)?.[0]
  if (!label && !/^(?:!\[\[|%%|\^\[|#[^\s#]|\\.)/.test(raw)) return false
  if (raw.includes("<!--") || raw.includes("|") && /^\s*\|? *:?-+:? *(?:\||$)/.test(cx.peekLine())) return false
  const from = cx.lineStart + line.pos, end = from + (label?.length ?? 1)
  const tokens = label ? [cx.elt("Link", from, end, [
    cx.elt("LinkMark", from, from + 1), cx.elt("LinkMark", end - 1, end),
  ])] : []
  tokens.push(...cx.parser.parseInline(raw.slice(end - from), end))
  cx.addElement(cx.elt("Paragraph", from, from + raw.length, tokens))
  cx.nextLine()
  return true
}

export function indentedCode(parser: () => Parser): MarkdownConfig {
  let activeInput: Input | undefined
  const code = new WeakSet<BlockContext>()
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
      leaf: listParagraph,
      parse(cx, line) {
        if (!activeInput || cx.parentType(0).prop(reading)) return false
        const parent = cx.parentType().name
        const previous = listMargin(cx, line)
        if (code.delete(cx) && line.indent < line.baseIndent + 4 &&
            previousLine(activeInput, cx.lineStart).trim() && resumeMarkdown(cx, line)) return true
        if (parent === "ListItem") {
          const indent = line.text.slice(0, line.pos)
          if (indent.trim()) return false
          const margin = Math.min(line.baseIndent, previous ?? line.baseIndent)
          const width = indentColumns(indent)
          if (width < margin + 4) return false
          if (canStartCode(activeInput, cx.lineStart)) {
            code.add(cx)
            if (line.indent >= line.baseIndent + 4) return false
            return listCode(cx, line, margin + 4)
          }
          if (line.indent < line.baseIndent + 4) return false
        } else {
          if (parent !== "Document" || line.indent < 4) return false
          // After a wide marker Lezer can end the list prematurely
          // because a tab follows a partial group of spaces.
          const width = indentColumns(line.text.slice(0, line.pos))
          const aligned = previous != null && previous > line.indent && width >= previous && width < previous + 4
          if (!cx.lineStart || !aligned && canStartCode(activeInput, cx.lineStart)) {
            code.add(cx)
            return false
          }
        }
        const start = cx.lineStart + line.pos
        const first = line.text.slice(line.pos), opener = /^(`{3,})[^`]*$/.exec(first)
        if (opener) return longCode(cx, line, opener[1].length, true)
        const rows = [first]
        while (cx.nextLine() && line.indent >= 4 && line.pos < line.text.length) rows.push(line.text)
        const content = rows.join("\n")
        cx.addElement(cx.elt("Paragraph", start, start + content.length, cx.parser.parseInline(content, start)))
        return true
      },
    }],
  }
}
