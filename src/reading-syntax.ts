import { NodeProp } from "@lezer/common"
import type { MarkdownConfig } from "@lezer/markdown"

// Lezer keeps endLeaf callbacks even after removing a named block
// parser. Mark the reading grammar so editor-only paragraph boundaries
// also disappear from a rendered callout and its inline fragments.
export const reading = new NodeProp<boolean>()
export const readingSyntax: MarkdownConfig = {
  props: [reading.add({ Document: true })],
  remove: ["SingleLineHeadings", "SetextHeading", "LineLinks", "OpenReference", "NumberedLine", "PrefixedHTML", "ClosedHTML"],
}
