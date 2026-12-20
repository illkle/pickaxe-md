import { syntaxTree } from "@codemirror/language"
import { StateEffect, StateField, type EditorState, type Extension, type Line, type Range } from "@codemirror/state"
import { Decoration, ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view"
import type { SyntaxNodeRef, Tree } from "@lezer/common"

export type PreviewMode = "live" | "source"

/** Rules may add inline and line decorations. Reveal defaults to the active line. */
export interface PreviewFeature {
  readonly theme?: Extension
  readonly reveal?: "line" | "span" | "never"
  /** Active lines are included only when the feature manages its own reveal. */
  decorateLine?(line: Line, tree: Tree, ranges: Range<Decoration>[], active: boolean, state: EditorState): void
  decorate(node: SyntaxNodeRef, state: EditorState, ranges: Range<Decoration>[]): void
}

export const setPreviewMode = StateEffect.define<PreviewMode>()

const mode = StateField.define<PreviewMode>({
  create: () => "live",
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setPreviewMode)) value = effect.value
    }
    return value
  },
})

export function previewMode(state: EditorState): PreviewMode {
  return state.field(mode)
}

function render(view: EditorView, features: readonly PreviewFeature[]) {
  const { state } = view
  if (previewMode(state) === "source") return Decoration.none

  const active = state.selection.ranges.map(range => ({
    from: state.doc.lineAt(range.from).from,
    to: state.doc.lineAt(range.to).to,
  }))
  const ranges: Range<Decoration>[] = []
  const tree = syntaxTree(state)
  const lineFeatures = features.filter(f => f.decorateLine)
  let previousLine = 0, previousEnd = -1
  for (const { from, to } of view.visibleRanges) {
    if (lineFeatures.length) {
      const end = state.doc.lineAt(to).number
      for (let i = Math.max(previousLine + 1, state.doc.lineAt(from).number); i <= end; i++) {
        const line = state.doc.line(i)
        const selected = active.some(range => range.from <= line.to && range.to >= line.from)
        for (const feature of lineFeatures) {
          if (!selected || feature.reveal === "never") feature.decorateLine?.(line, tree, ranges, selected, state)
        }
      }
      previousLine = end
    }
    tree.iterate({
      from, to,
      enter(node) {
        if (node.name === "FencedCode" || node.name === "CodeBlock") return false
        // A node spanning multiple visible fragments needs only one decoration.
        if (node.from <= previousEnd) return
        const onLine = active.some(line => line.from < node.to && node.from <= line.to)
        const inSpan = onLine && state.selection.ranges.some(r => r.from <= node.to && node.from <= r.to)
        for (const feature of features) {
          if (feature.reveal === "span" ? inSpan : feature.reveal !== "never" && onLine) continue
          feature.decorate(node, state, ranges)
        }
      },
    })
    previousEnd = to
  }
  return Decoration.set(ranges, true)
}

/** Install once alongside a Markdown language extension. */
export function livePreview(options: {
  features: readonly PreviewFeature[]
  mode?: PreviewMode
}): Extension {
  const { features } = options
  const plugin = ViewPlugin.fromClass(class {
    decorations
    constructor(view: EditorView) {
      this.decorations = render(view, features)
    }
    update(update: ViewUpdate) {
      const { state, startState } = update
      if (update.docChanged || update.viewportChanged || update.selectionSet ||
          syntaxTree(state) !== syntaxTree(startState) ||
          previewMode(state) !== previewMode(startState) ||
          state.readOnly !== startState.readOnly) {
        this.decorations = render(update.view, features)
      }
    }
  }, { decorations: value => value.decorations })

  return [
    mode.init(() => options.mode ?? "live"),
    features.map(feature => feature.theme ?? []),
    plugin,
  ]
}
