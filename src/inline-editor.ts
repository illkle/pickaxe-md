import { Facet, type Extension } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { SyntaxNode, Tree } from "@lezer/common"

// A nested editor can reuse the host's parser, inline features and editing
// preferences without importing a preset or recursively mounting block widgets.
export const inlineEditor = Facet.define<() => Extension>()
export const parentEditor = Facet.define<EditorView>()
export function owner(view: EditorView) {
  return view.state.facet(parentEditor)[0] ?? view
}

// A child with an active completion or selected image gets first use of
// the keys that would otherwise move to another cell.
export const inlineKeys = Facet.define<(view: EditorView, key: string) => boolean>()

export type InlineImage = (view: EditorView, node: SyntaxNode, raw: string, signal: AbortSignal) => HTMLElement | undefined
export const inlineImage = Facet.define<InlineImage>()

/** Only the optional HTML provider can approve a pair of safe tag names.
 * Attributes are never passed to the static cell renderer. */
export interface InlineHTML {
  tags(tree: Tree, text: string): Map<number, string>
  block(view: EditorView, raw: string): DocumentFragment | undefined
  extension: Extension
}
export const inlineHTML = Facet.define<InlineHTML>()
