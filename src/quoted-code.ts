import type { Element, MarkdownConfig } from "@lezer/markdown"
import { reading } from "./reading-syntax.js"

// In the editor a fence at the quote margin toggles inline code. The
// text can continue without another '>' and even across blank lines.
// Retain structural markers for navigation, headings and disclosures.
const fence = /^(?:`{3,}|~{3,})/
const item = /^ {0,3}(?:[-+*]|\d+[.)])[ \t]/
const rule = /^ {0,3}([-*])(?:[ \t]*\1){2,}[ \t]*$/

export const quotedCode: MarkdownConfig = {
  defineNodes: [{ name: "QuotedCode", block: true }, "QuotedCodeText"],
  parseBlock: [{
    name: "QuotedCode", before: "FencedCode",
    parse(cx, line) {
      if (line.next !== 96 && line.next !== 126 || cx.parentType().name !== "Blockquote" ||
          cx.parentType(0).prop(reading) || !fence.test(line.text.slice(line.pos))) return false
      const from = cx.lineStart + line.pos
      let to = cx.lineStart + line.text.length
      const nodes = [cx.elt("QuotedCodeText", from, to)]
      let blank = false
      while (cx.nextLine()) {
        const raw = line.text, base = cx.lineStart
        if (/^ {0,3}(?:`{3,}|~{3,})/.test(raw) || item.test(raw) && !rule.test(raw)) break
        const prefix = /^[ \t>]*/.exec(raw)![0], quoted = prefix.includes(">")
        const first = base + prefix.length
        const rest = raw.slice(prefix.length)
        to = base + raw.length
        const parts: Element[] = []
        for (const mark of prefix.matchAll(/>/g))
          parts.push(cx.elt("QuoteMark", base + mark.index, base + mark.index + 1))
        const toggle = quoted && fence.test(rest)
        const label = quoted && (blank || prefix.indexOf(">") !== prefix.lastIndexOf(">")) &&
          /^\[![^\]]+\][+-]?(?:[ \t]|$)/.exec(rest)?.[0]
        const indented = blank && /^(?: {4}| *\t)/.test(raw)
        blank = !rest && !quoted
        const close = !indented && !toggle && /(?<!`)`{3}(?!`)/.exec(rest)
        const end = close ? first + close.index + 3 : to
        if (end > first) {
          const marks = close ? [cx.elt("CodeMark", end - 3, end)] : []
          const level = !quoted && prefix.length < 4 && /^(#{1,6})(?: |$)/.exec(rest)?.[1].length
          if (level) {
            const children = [cx.elt("HeaderMark", first, first + level)]
            const body = first + level + 1
            const trailing = !close && /(?<!\\)#+$/.exec(rest.slice(level + 1))
            const last = trailing ? end - trailing[0].length : end
            if (body < last) children.push(cx.elt("QuotedCodeText", body, last, marks))
            if (last < end) children.push(cx.elt("HeaderMark", last, end))
            parts.push(cx.elt("ATXHeading" + level, first, end, children))
          } else {
            const start = first + (label ? label.length : 0)
            if (start < end) parts.push(cx.elt("QuotedCodeText", start, end, marks))
          }
        }
        if (end < to) parts.push(...cx.parser.parseInline(raw.slice(end - base), end))
        if (label) nodes.push(cx.elt("Blockquote", base + prefix.indexOf(">"), to, parts))
        else nodes.push(...parts)
        if (toggle || close) {
          cx.nextLine()
          break
        }
      }
      cx.addElement(cx.elt("QuotedCode", from, to, nodes))
      return true
    },
  }],
}
