import type { InlineContext } from "@lezer/markdown"

const endings = new WeakMap<InlineContext, Map<number, number>>()

// A bracket in a link, an escape or inline code is not the end of the
// note. Index pairs once per inline context, including unfinished input.
export function inlineNoteEnd(cx: InlineContext, pos: number) {
  let pairs = endings.get(cx)
  if (!pairs) {
    endings.set(cx, pairs = new Map())
    const tokens = Array.from(cx.text.matchAll(/\\[^\n]|`+|\[|\]|\n/g))
    const code = new Map<number, number>(), next = new Map<number, number>()
    for (let i = tokens.length - 1; i >= 0; i--) {
      const value = tokens[i][0]
      if (value === "\n") next.clear()
      if (value[0] !== "`") continue
      const end = next.get(value.length)
      if (end != null) code.set(i, end)
      next.set(value.length, i)
    }
    const stack: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i], at = cx.offset + token.index
      if (token[0] === "\n") stack.length = 0
      else if (token[0] === "[") stack.push(at)
      else if (token[0] === "]" && stack.length) {
        const open = stack.pop()!
        if (cx.char(open - 1) === 94) pairs.set(open - 1, at)
      } else if (token[0][0] === "`") i = code.get(i) ?? i
    }
  }
  return pairs.get(pos)
}
