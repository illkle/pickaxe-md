import { nativeSelection } from "./dom-selection.js"
import { syntaxTree } from "@codemirror/language"
import { Facet, StateField, type SelectionRange, type EditorState, type Range, type Transaction } from "@codemirror/state"
import { BlockWrapper, Decoration, EditorView } from "@codemirror/view"
import { IterMode, NodeProp, type SyntaxNode, type Tree } from "@lezer/common"
import { previewMode, previewRanges } from "./index.js"
import { renderedLine } from "./markers.js"
import { parentEditor } from "./inline-editor.js"

// All installed block features share one walk of the current parse tree.
// Do not retain nodes for features the host didn't install.
const wanted = Facet.define<readonly string[], ReadonlySet<string>>({ combine: lists => new Set(lists.flat()) })
// Lezer reuses unchanged subtrees even after an edit moves them to a
// new offset. A subtree without a requested node stays empty. Cache only
// this fact, never a SyntaxNode pointing at the old document.
const empty = new WeakMap<Tree, ReadonlySet<string>>()
const cache = new WeakMap<Tree, { names: ReadonlySet<string>, nodes: Map<string, SyntaxNode[]> }>()

function containsPreview(tree: Tree, names: ReadonlySet<string>, depth = 0): boolean {
  if (empty.get(tree) === names) return false
  // A positive result falls back to the normal Lezer cursor, including
  // for deeply nested syntax and mounted languages supplied by the host.
  if (depth >= 32 || names.has(tree.type.name) || tree.prop(NodeProp.mounted)) return true
  if (tree.type.name !== "FencedCode" && tree.type.name !== "CodeBlock") {
    for (const child of tree.children) {
      if ("children" in child) {
        if (containsPreview(child, names, depth + 1)) return true
      } else {
        // TreeBuffer stores a flat sequence of type, start, end and endIndex.
        const { buffer, set } = child
        for (let i = 0; i < buffer.length; i += 4)
          if (names.has(set.types[buffer[i]].name)) return true
      }
    }
  }
  if (tree.children.length) empty.set(tree, names)
  return false
}

export function previewNodes(state: EditorState, type: string): readonly SyntaxNode[] {
  const tree = syntaxTree(state)
  const names = state.facet(wanted)
  let index = cache.get(tree)
  if (index?.names !== names) {
    const nodes = new Map<string, SyntaxNode[]>()
    for (const name of names) nodes.set(name, [])
    tree.iterate({
      mode: IterMode.IncludeAnonymous,
      enter(n) {
        if (n.name === "FencedCode" || n.name === "CodeBlock") return false
        if (n.tree && n.type.isAnonymous && !containsPreview(n.tree, names)) return false
        nodes.get(n.name)?.push(n.node)
      },
    })
    cache.set(tree, index = { names, nodes })
  }
  return index.nodes.get(type) ?? []
}

// Unless a selection endpoint crosses a block boundary, the set of blocks
// it intersects (or fully contains) cannot change. Include both edges for
// empty cursors, shared boundaries and reverse selections.
function crossed(edges: readonly number[], before: readonly SelectionRange[], after: readonly SelectionRange[]) {
  if (!edges.length || before === after) return false
  if (before.length !== after.length) return true
  function between(a: number, b: number) {
    if (a === b) return false
    const start = Math.min(a, b), end = Math.max(a, b)
    let low = 0, high = edges.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (edges[mid] < start) low = mid + 1
      else high = mid
    }
    return low < edges.length && edges[low] <= end
  }
  return before.some(({ from, to }, i) => between(from, after[i].from) || between(to, after[i].to))
}

interface Watch {
  /** Keep literal markers in Source, without any replacements. */
  source?: boolean
  selection?: "document" | "lineStart" | "line" | false
  changed?: (tr: Transaction) => boolean
}

type Render = (node: SyntaxNode, state: EditorState, ranges: Range<Decoration>[], wrappers: Range<BlockWrapper>[],
  addBoundary: (pos: number) => void) => void

// Multi-line replacements must be direct decorations so CM can compute its viewport.
export function previewBlocks(type: string | readonly string[], render: Render, watch: Watch = {}) {
  const types = typeof type === "string" ? [type] : type
  const select = watch.selection === "document" ? (state: EditorState) => state.selection.ranges : previewRanges
  function build(state: EditorState, previous?: number[]) {
    const edges = previous ?? []
    const addBoundary = (pos: number) => { if (!previous) edges.push(pos) }
    const wrappers: Range<BlockWrapper>[] = []
    const ranges: Range<Decoration>[] = []
    if (watch.source || previewMode(state) === "live") {
      for (const name of types) for (const node of previewNodes(state, name)) {
        if (!previous && watch.selection !== false) {
          edges.push(watch.selection === "lineStart" ? state.doc.lineAt(node.from).from : node.from, node.to)
          if (watch.selection === "line") edges.push(state.doc.lineAt(node.from).from, state.doc.lineAt(node.to).to)
        }
        render(node, state, ranges, wrappers, addBoundary)
      }
      if (!previous) edges.sort((a, b) => a - b)
    }
    return { edges, decorations: Decoration.set(ranges, true), wrappers: BlockWrapper.set(wrappers, true) }
  }
  return StateField.define<ReturnType<typeof build>>({
    create: build,
    update(value, tr) {
      const before = tr.startState, after = tr.state
      if (tr.docChanged || tr.reconfigured || syntaxTree(before) !== syntaxTree(after) || previewMode(before) !== previewMode(after))
        return build(after)
      if (before.readOnly !== after.readOnly || watch.changed?.(tr) ||
          watch.selection !== false && previewMode(after) === "live" && crossed(value.edges, select(before), select(after)))
        return build(after, value.edges)
      return value
    },
    provide: field => [
      wanted.of(types),
      EditorView.decorations.from(field, value => value.decorations),
      EditorView.blockWrappers.from(field, value => value.wrappers),
      renderedLine.of((state, row) => {
        const { wrappers, decorations } = state.field(field)
        let visible = false
        // A block wrapper owns complete lines even when its range ends
        // just before a sibling widget at the final line's boundary.
        wrappers.between(row.from, row.to, (a, b) => { if (a <= row.from && b >= row.from) visible = true })
        decorations.between(row.from, row.to, (a, b, d) => {
          if (d.spec.renderedLine && a <= row.from && b >= row.to) visible = true
        })
        return visible
      }),
    ],
  })
}

// A shift-click on a non-editable block can extend a nested editor's
// text selection to its edge. Keep its original anchor and keyboard focus.
export function extendNestedSelection(view: EditorView, event: MouseEvent) {
  const active = view.root.activeElement, win = view.dom.ownerDocument.defaultView!
  if (!event.shiftKey || event.button || !(active instanceof win.HTMLElement) ||
      active === view.contentDOM || !view.dom.contains(active)) return false
  const nested = EditorView.findFromDOM(active)
  if (nested?.state.facet(parentEditor)[0] !== view || nested.composing) return false
  const after = active.compareDocumentPosition(event.target as Node) & win.Node.DOCUMENT_POSITION_FOLLOWING
  const head = after ? nested.state.doc.length : 0
  nested.dispatch({ selection: { anchor: nested.state.selection.main.anchor, head }, userEvent: "select.pointer" })
  event.preventDefault()
  return true
}

export function revealOnClick(view: EditorView, box: HTMLElement, length: number, afterSource = false) {
  const doc = box.ownerDocument, win = doc.defaultView!
  // A second click or a drag selects rendered text. Give that gesture
  // priority over switching the whole element back to its Markdown.
  box.onclick = event => {
    const target = event.target as Element
    // A disclosure without an explicit summary has a browser-generated
    // label. Its click is retargeted to the details element itself.
    if (event.detail > 1 || event.shiftKey || event.defaultPrevented || target.closest("summary") ||
        target.matches("details:not(:has(> summary))")) return
    const selection = nativeSelection(box)
    if (selection && !selection.isCollapsed && (box.contains(selection.anchorNode) || box.contains(selection.focusNode))) return
    // A click near an edge can put the native caret directly before or
    // after the widget, revealing the source and unmounting it first.
    const from = view.posAtDOM(box) - (afterSource ? length : 0), to = from + length
    const { doc: source, selection: before } = view.state
    const controller = new win.AbortController()
    const timer = win.setTimeout(() => {
      controller.abort()
      const { state } = view
      if (!view.dom.isConnected || state.doc !== source || previewMode(state) !== "live") return
      const cursor = state.selection.main
      const edge = cursor.empty && (cursor.head === from || cursor.head === to)
      if (!edge && (!box.isConnected || before !== state.selection)) return
      view.focus()
      view.dispatch({ selection: { anchor: to, head: from }, scrollIntoView: true })
    }, 150)
    const cancel = () => { win.clearTimeout(timer); controller.abort() }
    for (const type of ["mousedown", "keydown", "beforeinput", "dragstart"])
      doc.addEventListener(type, cancel, { capture: true, signal: controller.signal })
    win.addEventListener("blur", cancel, { signal: controller.signal })
  }
}
