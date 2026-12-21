import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { SyntaxNode, Tree } from "@lezer/common"
import { addressEnd } from "./inline-tokens.js"
import { parentEditor } from "./inline-editor.js"

const definitions = new WeakMap<Tree, Map<string, string>>()
export function reference(state: EditorState, label: string) {
  state = state.facet(parentEditor)[0]?.state ?? state
  const tree = syntaxTree(state)
  let values = definitions.get(tree)
  if (!values) {
    const found = new Map<string, string>()
    tree.iterate({ enter(node) {
      if (node.name !== "LinkReference") return
      const key = node.node.getChild("LinkLabel"), url = node.node.getChild("URL")
      if (!key || !url || url.from <= key.to) return
      // An unfinished definition can contain inline links in its prose.
      // Only a destination immediately following the label can resolve it.
      if (!/^[ \t]*\n?[ \t]*$/.test(state.doc.sliceString(key.to + 1, url.from))) return
      const id = state.doc.sliceString(key.from + 1, key.to - 1).trim().toLowerCase()
      if (!found.has(id)) found.set(id, state.doc.sliceString(url.from, url.to))
    } })
    definitions.set(tree, values = found)
  }
  return values.get(label.trim().toLowerCase())
}

// With an indent or a malformed footnote label the destination is an
// inline run. A local path and its quoted title share one caret stop.
// Never let an inline replacement claim a line break.
export function definitionTarget(state: EditorState, definition: SyntaxNode) {
  const url = definition.getChild("URL")
  if (!url) return
  const { from } = url
  const line = state.doc.lineAt(from)
  const standalone = state.doc.lineAt(definition.from).from === definition.from &&
    state.sliceDoc(definition.from, definition.from + 2) !== "[^"
  const raw = state.sliceDoc(from, url.to)
  const address = addressEnd(raw, 0, false) > 0
  const title = definition.getChild("LinkTitle")
  const to = !standalone && !address && title && title.to <= line.to ? title.to : url.to
  return { from, to, standalone, address, raw }
}
