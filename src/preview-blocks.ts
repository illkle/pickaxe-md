import { syntaxTree } from "@codemirror/language"
import { StateField, type EditorState, type Range } from "@codemirror/state"
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view"
import type { SyntaxNode, Tree } from "@lezer/common"
import { previewMode } from "./index.js"

// Multi-line replacements must be direct decorations so CM can compute its viewport.
export function previewBlocks(type: string, render: (node: SyntaxNode, state: EditorState, ranges: Range<Decoration>[]) => void) {
  const cache = new WeakMap<Tree, SyntaxNode[]>()
  function build(state: EditorState) {
    if (previewMode(state) === "source") return Decoration.none
    const ranges: Range<Decoration>[] = []
    const tree = syntaxTree(state)
    let nodes = cache.get(tree)
    if (!nodes) {
      const found: SyntaxNode[] = []
      tree.iterate({ enter(n) {
        if (n.name === type) found.push(n.node)
        if (n.name === "FencedCode" || n.name === "CodeBlock") return false
      } })
      cache.set(tree, nodes = found)
    }
    for (const node of nodes) render(node, state, ranges)
    return Decoration.set(ranges, true)
  }
  return StateField.define<DecorationSet>({
    create: build,
    update(value, tr) {
      if (!tr.docChanged && !tr.selection && !tr.effects.length &&
          tr.startState.readOnly === tr.state.readOnly && syntaxTree(tr.startState) === syntaxTree(tr.state)) return value
      return build(tr.state)
    },
    provide: field => EditorView.decorations.from(field),
  })
}

export function reveal(view: EditorView, dom: HTMLElement) {
  view.dispatch({ selection: { anchor: view.posAtDOM(dom) + 1 }, scrollIntoView: true })
  view.focus()
}
