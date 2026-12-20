import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { Tree } from "@lezer/common"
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
      const id = state.doc.sliceString(key.from + 1, key.to - 1).trim().toLowerCase()
      if (!found.has(id)) found.set(id, state.doc.sliceString(url.from, url.to))
    } })
    definitions.set(tree, values = found)
  }
  return values.get(label.trim().toLowerCase())
}
