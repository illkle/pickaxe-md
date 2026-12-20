import { syntaxTree } from "@codemirror/language"
import { StateField, type EditorState, type Range } from "@codemirror/state"
import { BlockWrapper, Decoration, EditorView } from "@codemirror/view"
import type { SyntaxNode, Tree } from "@lezer/common"
import { previewMode } from "./index.js"
import { renderedLine } from "./markers.js"

// Multi-line replacements must be direct decorations so CM can compute its viewport.
export function previewBlocks(type: string | readonly string[], render: (node: SyntaxNode, state: EditorState, ranges: Range<Decoration>[], wrappers: Range<BlockWrapper>[]) => void) {
  const types = new Set(typeof type === "string" ? [type] : type)
  const cache = new WeakMap<Tree, SyntaxNode[]>()
  function build(state: EditorState) {
    if (previewMode(state) === "source") return { decorations: Decoration.none, wrappers: BlockWrapper.set([]) }
    const wrappers: Range<BlockWrapper>[] = []
    const ranges: Range<Decoration>[] = []
    const tree = syntaxTree(state)
    let nodes = cache.get(tree)
    if (!nodes) {
      const found: SyntaxNode[] = []
      tree.iterate({ enter(n) {
        if (types.has(n.name)) found.push(n.node)
        if (n.name === "FencedCode" || n.name === "CodeBlock") return false
      } })
      cache.set(tree, nodes = found)
    }
    for (const node of nodes) render(node, state, ranges, wrappers)
    return { decorations: Decoration.set(ranges, true), wrappers: BlockWrapper.set(wrappers, true) }
  }
  return StateField.define<ReturnType<typeof build>>({
    create: build,
    update(value, tr) {
      if (!tr.docChanged && !tr.selection && !tr.effects.length &&
          tr.startState.readOnly === tr.state.readOnly && syntaxTree(tr.startState) === syntaxTree(tr.state)) return value
      return build(tr.state)
    },
    provide: field => [
      EditorView.decorations.from(field, value => value.decorations),
      EditorView.blockWrappers.from(field, value => value.wrappers),
      renderedLine.of((state, row) => {
        const { wrappers, decorations } = state.field(field)
        let visible = false
        wrappers.between(row.from, row.to, (a, b) => { if (a <= row.from && b >= row.to) visible = true })
        decorations.between(row.from, row.to, (a, b, d) => {
          if (d.spec.renderedLine && a <= row.from && b >= row.to) visible = true
        })
        return visible
      }),
    ],
  })
}
