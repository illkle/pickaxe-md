import type { SyntaxNode } from "@lezer/common"

function emphasis(node: SyntaxNode) {
  switch (node.name) {
    case "Emphasis": case "OpenItalic": return "italic"
    case "StrongEmphasis": case "OpenStrong": return "bold"
  }
}

// In *one _two_ three* the underscores remain literal punctuation. The
// preview, the current style and destructive commands must agree on this.
export function literalInline(node: SyntaxNode) {
  // Quoted text only accepts single-backtick spans. A block fence is
  // a different node and remains available to the code block feature.
  if ((node.name === "InlineCode" || node.name === "OpenCode") && node.firstChild!.to > node.from + 1) {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.name === "Blockquote") return true
    }
  }
  if (node.name === "Hashtag") return node.parent?.name === "InlineComment" && node.parent.from + 2 === node.from
  const style = emphasis(node)
  if (!style) return false
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === "OpenBoth" || emphasis(parent) === style) return true
  }
  return false
}
