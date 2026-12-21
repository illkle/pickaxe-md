import type { Element, InlineContext, MarkdownConfig, MarkdownParser } from "@lezer/markdown"
import type { SyntaxNode } from "@lezer/common"
import { htmlTag } from "./html-tags.js"

// A style can close while another is still active, e.g. **one *two** three*.
// Keep ordinary Markdown nodes for simple pairs and represent overlapping
// runs with sibling markers. A triple marker can toggle two independent bits.
const styles = [
  { bit: 1, mark: "ItalicMark", kind: "italic", node: "Emphasis", open: "OpenItalic" },
  { bit: 2, mark: "BoldMark", kind: "bold", node: "StrongEmphasis", open: "OpenStrong" },
  { bit: 4, mark: "StrikeMark", kind: "strikethrough", node: "Strikethrough", open: "OpenStrike" },
  { bit: 8, mark: "ColorMark", kind: "highlight", node: "Highlight", open: "OpenHighlight" },
] as const
// The parser, both display modes and formatting commands agree on the
// semantic style, including while its closing marker is still missing.
export const kinds = new Map<string, FormattingSpan["kind"]>()
for (const style of styles) {
  kinds.set(style.open, style.kind)
  kinds.set(style.node, style.kind)
}
export function inlineKind(name: string) {
  return name === "InlineCode" || name === "OpenCode" ? "code" : kinds.get(name)
}

const parsed = new WeakMap<InlineContext, { groups: Map<number, Element>, brackets: boolean }>()
const plain = new WeakMap<MarkdownParser, MarkdownParser>()

// Let the configured grammar protect inline code, links, escapes, and
// host extensions. Only the gaps between these tokens can open a style.
function protectedTokens(cx: InlineContext) {
  let grammar = plain.get(cx.parser)
  if (!grammar) {
    grammar = cx.parser.configure({ remove: ["FormattingRuns", "Emphasis", "Strikethrough", "Highlight"] })
    plain.set(cx.parser, grammar)
  }
  return grammar.parseInline(cx.text, cx.offset)
}

function rank(char: string | undefined) {
  return !char || /\s/.test(char) ? 0 : /[\p{P}\p{S}]/u.test(char) ? 1 : 2
}

// The same punctuation rules apply when a quote or heading starts a
// new parse block in the middle of a style.
export function canClose(symbol: string, size: number, before?: string, after?: string) {
  if (symbol === "=" || symbol === "~") return size !== 2 || before !== " " || after !== " "
  const left = rank(before), right = rank(after)
  return left > 0 && left >= right && !(symbol === "_" && left === 2 && right === 2)
}

export function formattingPattern() {
  return /\*{1,3}|_{1,3}|={2,}|~{2,}/g
}

function scan(cx: InlineContext) {
  const { text, offset } = cx
  const result = new Map<number, Element>()
  const protectedParts = protectedTokens(cx)
  let index = 0, active = 0, first = 0, html = 0
  const symbols: string[] = []
  let tokens: Element[] = []
  function finish(to: number) {
    const from = tokens[0].from
    const style = styles.find(s => s.bit === first)
    if (style) {
      const type = first <= 2 ? "EmphasisMark" : style.node + "Mark"
      const last = tokens.length - 1
      tokens[0] = cx.elt(active ? "OpenMark" : type, from, tokens[0].to)
      if (!active) tokens[last] = cx.elt(type, tokens[last].from, to)
      result.set(from, cx.elt(active ? style.open : style.node, from, to, tokens))
    } else result.set(from, cx.elt("FormattingRun", from, to, tokens))
    tokens = []
  }
  function include(part: Element) {
    if (!active) return
    const name = cx.parser.nodeSet.types[part.type].name
    // A delimiter in inline HTML must not close an outer Markdown
    // style. Retain the tags so the host can render or reveal them.
    if (name === "HTMLTag") html = Math.max(0, html + (htmlTag(cx.slice(part.from, part.to))?.depth ?? 0))
    if (name === "Link" || name === "Image" || name === "InlineComment" || name === "InlineNote" || name === "OpenInlineNote")
      tokens.push(...cx.parser.parseInline(cx.slice(part.from, part.to), part.from))
    else tokens.push(part)
  }
  const pattern = formattingPattern()
  for (let match; (match = pattern.exec(text));) {
    const start = match.index, size = match[0].length, symbol = match[0][0]
    const from = offset + start, to = from + size
    while (index < protectedParts.length && protectedParts[index].to <= from) include(protectedParts[index++])
    const part = protectedParts[index]
    if (part && part.from < to) {
      // A trailing double underscore can close a strong span after a
      // tag. Internal underscores and a single suffix belong to the tag.
      const suffix = symbol === "_" && active & 2 && symbols[2] === "_" &&
        cx.parser.nodeSet.types[part.type].name === "Hashtag" && /_{2,3}$/.exec(cx.slice(part.from, part.to))
      if (suffix && part.to - suffix[0].length > part.from + 1) {
        const close = part.to - suffix[0].length
        if (from < close) {
          pattern.lastIndex = close - offset
          continue
        }
        include(cx.elt("Hashtag", part.from, close))
        index++
      } else {
        pattern.lastIndex = part.to - offset
        continue
      }
    }
    if (html) continue
    const before = text[start - 1], after = text[start + size]
    let change = 0
    if (symbol === "=" || symbol === "~") {
      const bit = symbol === "=" ? 8 : 4
      if (active & bit ? canClose(symbol, size, before, after) : after && !/\s/.test(after))
        change = bit
    } else {
      const left = rank(before), right = rank(after)
      // Underscores inside a word are always literal.
      if (symbol !== "_" || left !== 2 || right !== 2) {
        for (const bit of [1, 2]) {
          if (!(size & bit)) continue
          if (active & bit ? symbols[bit] === symbol && canClose(symbol, size, before, after) : right && right >= left) {
            symbols[bit] = symbol
            change |= bit
          }
        }
      }
    }
    if (!change) {
      if (!active) result.set(from, cx.elt("LiteralRun", from, to))
      continue
    }
    if (!active) first = change
    else if (active !== change) first = 0
    active ^= change
    const name = change === 3 ? "BothMark" : change === 8 && !(active & 8) ? "HighlightMark" :
      styles.find(s => s.bit === change)!.mark
    tokens.push(cx.elt(name, from, to))
    if (!active) finish(to)
  }
  if (active) {
    for (; index < protectedParts.length; index++) include(protectedParts[index])
    finish(cx.end)
  }
  return result
}

export const formattingRuns: MarkdownConfig = {
  defineNodes: ["FormattingRun", "BothMark", ...styles.map(s => s.mark)],
  parseInline: [{
    name: "FormattingRuns", before: "Emphasis",
    parse(cx, ch, pos) {
      if (ch !== 42 && ch !== 95 && !((ch === 61 || ch === 126) && cx.char(pos + 1) === ch)) return -1
      let entry = parsed.get(cx)
      if (!entry) parsed.set(cx, entry = { groups: scan(cx), brackets: cx.text.includes("[") })
      const group = entry.groups.get(pos)
      return group && (!entry.brackets || !cx.hasOpenLink) ? cx.addElement(group) : -1
    },
  }],
}

export interface FormattingSpan {
  from: number
  start: number
  end: number
  to: number
  kind: typeof styles[number]["kind"]
  open: boolean
}

export function formattingSpans(node: SyntaxNode) {
  const spans: FormattingSpan[] = [], active: (FormattingSpan | undefined)[] = []
  for (let token = node.firstChild; token; token = token.nextSibling) {
    const name = token.name === "HighlightMark" ? "ColorMark" : token.name
    for (const { bit, mark, kind } of styles) {
      if (name !== mark && !(name === "BothMark" && bit <= 2)) continue
      const start = active[bit]
      if (start) {
        start.end = token.from
        start.to = token.to
        start.open = false
        active[bit] = undefined
      } else {
        const part = { from: token.from, start: token.to, end: node.to, to: node.to, kind, open: true }
        spans.push(part)
        active[bit] = part
      }
    }
  }
  return spans
}
