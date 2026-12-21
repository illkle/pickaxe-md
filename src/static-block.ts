import { Facet, type EditorState, type Text, type RangeSet, type Transaction } from "@codemirror/state"
import type { BlockWrapper, WidgetType } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"

// Optional features own the display of their blocks inside a rendered
// container. A nested preview does not take over document editing.
export const staticBlock = Facet.define<(node: SyntaxNode, text: Text, state: EditorState) => WidgetType | undefined>()

// The portable representation is optional and independent of UI widgets.
export const copyBlock = Facet.define<(name: string, raw: string, doc: Document) => Node | undefined>()

export const containers = Facet.define<RangeSet<BlockWrapper>>()

// An enclosing feature can reveal all of its HTML together when the
// user enters the container, even away from the individual tags.
export const containerSource = Facet.define<(state: EditorState, node: SyntaxNode) => boolean>()

export function insideContainer(state: EditorState, node: SyntaxNode) {
  return state.facet(containers).some(set => {
    let found = false
    set.between(node.from, node.from, (from, to) => { if (node.from >= from && node.to <= state.doc.lineAt(to).to) found = true })
    return found
  })
}

export function containersChanged(tr: Transaction) {
  return tr.startState.facet(containers) !== tr.state.facet(containers)
}
