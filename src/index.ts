import { syntaxTree } from "@codemirror/language"
import { EditorSelection, EditorState, Facet, StateEffect, StateField, type Extension, type Line, type Range, type SelectionRange } from "@codemirror/state"
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view"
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

/** Source owned by a renderer, e.g. literal Markdown inside inline HTML. */
export const literalRanges = Facet.define<DecorationSet>()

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
  const literal = state.facet(literalRanges)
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
        let skip = false
        for (const set of literal) {
          set.between(node.from, node.from, (start, end) => {
            if (start <= node.from && end >= node.to) skip = true
          })
          if (skip) return false
        }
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

// Keyboard navigation is calculated against the preceding visual layout.
// Snap endpoints before exposing the new line, while we still know which
// delimiters had zero width. Programmatic selections retain their offsets.
function visualRange(state: EditorState, marks: DecorationSet, range: SelectionRange) {
  const line = state.doc.lineAt(range.from)
  let { from, to } = range
  const whole = range.empty || line.to < to
  const pending = new Set([range.from, range.to])
  for (const point of pending) {
    marks.between(point, point, (left, right, { spec }) => {
      if (spec.previewHeading && range.empty && !(spec.trailing && range.goalColumn != null)) return
      if (spec.previewPrefix || spec.previewHeading) {
        if (from >= left && from <= right) from = left
        if (to >= left && to <= right) to = left
        return
      }
      const pair = spec.previewPair
      if (!pair) return
      const includesText = whole || (from <= pair.start && to >= pair.end)
      if (from >= pair.from && from <= pair.start) from = includesText ? pair.from : pair.start
      else if (from >= pair.end && from <= pair.to) from = pair.to
      if (to >= pair.end && to <= pair.to) to = includesText ? pair.to : pair.end
      else if (to >= pair.from && to <= pair.start) to = pair.from
    })
    // Consecutive pairs such as ***bold*** share one visible boundary.
    // Revisit each new endpoint at most once.
    pending.add(from)
    pending.add(to)
  }
  if (from > to || (from === range.from && to === range.to)) return range
  return range.anchor > range.head ? EditorSelection.range(to, from) : EditorSelection.range(from, to)
}

/** Install once alongside a Markdown language extension. */
export function livePreview(options: {
  features: readonly PreviewFeature[]
  mode?: PreviewMode
}): Extension {
  const { features } = options
  const visible = new WeakMap<EditorState, DecorationSet>()
  const plugin = ViewPlugin.fromClass(class {
    decorations
    constructor(view: EditorView) {
      this.decorations = render(view, features)
      visible.set(view.state, this.decorations)
    }
    update(update: ViewUpdate) {
      const { state, startState } = update
      if (update.docChanged || update.viewportChanged || update.selectionSet ||
          syntaxTree(state) !== syntaxTree(startState) ||
          previewMode(state) !== previewMode(startState) ||
          state.readOnly !== startState.readOnly) {
        this.decorations = render(update.view, features)
      }
      visible.set(state, this.decorations)
    }
  }, { decorations: value => value.decorations })

  return [
    mode.init(() => options.mode ?? "live"),
    EditorState.transactionFilter.of(tr => {
      if (!tr.selection || tr.docChanged || !tr.isUserEvent("select") || tr.isUserEvent("select.pointer")) return tr
      const marks = visible.get(tr.startState)
      if (!marks?.size) return tr
      const { selection } = tr
      const ranges = selection.ranges.map(r => visualRange(tr.startState, marks, r))
      if (ranges.every((r, i) => r === selection.ranges[i])) return tr
      return [tr, { selection: EditorSelection.create(ranges, selection.mainIndex) }]
    }),
    features.map(feature => feature.theme ?? []),
    plugin,
  ]
}
