import { syntaxTree } from "@codemirror/language"
import { EditorSelection, EditorState, Facet, StateEffect, StateField, type Extension, type Line, type Range, type SelectionRange } from "@codemirror/state"
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view"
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

/** Whether a renderer owns this entire source span, including its punctuation. */
export function isLiteral(state: EditorState, from: number, to: number) {
  for (const set of state.facet(literalRanges)) {
    let literal = false
    set.between(from, from, (a, b) => { if (a <= from && b >= to) literal = true })
    if (literal) return true
  }
  return false
}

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

// Keep geometry stable under the pointer. The real selection continues
// to update synchronously for copying, typing, undo and host callbacks.
const finishGesture = StateEffect.define<null>()
const beginMiddleDrag = StateEffect.define<null>()
const held = StateField.define<EditorSelection | "middle" | null>({
  create: () => null,
  update(value, tr) {
    if (tr.docChanged || tr.reconfigured || tr.effects.some(e => e.is(finishGesture) || e.is(setPreviewMode))) return null
    if (tr.effects.some(e => e.is(beginMiddleDrag))) return "middle"
    if (!tr.selection) return value
    return tr.isUserEvent("select.pointer") ? value ?? tr.startState.selection : null
  },
})

/** Selection to use for preview visibility during a mouse gesture. */
export function previewSelection(state: EditorState) {
  const selection = state.field(held, false)
  return selection && selection !== "middle" ? selection : state.selection
}

// Blur only changes disclosure. CodeMirror keeps every real range,
// including its direction, for clipboard commands and focus restoration.
const focusPreview = StateEffect.define<boolean>()
const activeEditor = StateField.define<boolean>({
  create: () => true,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(focusPreview)) value = effect.value
    return value
  },
})
const noRanges: readonly SelectionRange[] = []

/** Source ranges revealing Markdown in the active editor, empty while blurred. */
export function previewRanges(state: EditorState): readonly SelectionRange[] {
  return state.field(activeEditor, false) === false ? noRanges : previewSelection(state).ranges
}

const gestures = ViewPlugin.fromClass(class {
  private listeners?: AbortController
  private timer?: number
  private focusTimer?: number
  private destroyed = false
  private win: Window & typeof globalThis
  constructor(readonly view: EditorView) {
    this.win = view.dom.ownerDocument.defaultView!
    view.dom.addEventListener("focusin", this.checkFocus)
    view.dom.addEventListener("focusout", this.checkFocus)
    // Widgets and draggable labels can intercept the event before CM
    // sees it. Keep their DOM alive until the click or drop completes.
    view.contentDOM.addEventListener("mousedown", this.start, true)
    queueMicrotask(this.syncFocus)
  }
  private syncFocus = () => {
    const { view } = this
    if (this.destroyed || this.listeners || view.state.field(held)) return
    const target = view.root.activeElement
    // Keyboard menus keep the editor active. A rendered block or a cell
    // has a separate native selection.
    const active = target === view.contentDOM || !!target &&
      target.closest(".cm-editor") === view.dom && !!target.closest('[role="menu"],[aria-haspopup="menu"]')
    if (active !== view.state.field(activeEditor)) view.dispatch({ effects: focusPreview.of(active) })
  }
  private checkFocus = (event?: FocusEvent) => {
    // Restore disclosure before the next key. On blur, let the browser
    // finish moving between widgets before redrawing their contents.
    this.win.clearTimeout(this.focusTimer)
    if (event?.type === "focusin" && event.target === this.view.contentDOM) queueMicrotask(this.syncFocus)
    else this.focusTimer = this.win.setTimeout(this.syncFocus, 10)
  }
  private start = (event: MouseEvent) => {
    const { button } = event
    if (button > 1 || (event.target as Element).closest(".cm-editor") !== this.view.dom) return
    this.listeners?.abort()
    this.win.clearTimeout(this.timer)
    // Middle-button column selection tracks the revealed Markdown on
    // every pointer move. A left drag freezes the original layout.
    if (button === 1) this.view.dispatch({ effects: beginMiddleDrag.of(null) })
    const listeners = this.listeners = new this.win.AbortController()
    const options = { signal: listeners.signal, capture: true }
    const end = () => {
      listeners.abort()
      this.listeners = undefined
      if (this.view.state.field(held) === "middle") this.view.dispatch({ effects: finishGesture.of(null) })
      else this.schedule()
      this.checkFocus()
    }
    for (const event of ["mouseup", "dragend", "pointercancel"]) this.win.addEventListener(event, end, options)
    this.win.addEventListener("blur", end, { signal: listeners.signal })
    this.win.addEventListener("mousemove", e => { if (!e.buttons) end() }, options)
  }
  schedule() {
    this.win.clearTimeout(this.timer)
    if (this.view.state.field(held)) this.timer = this.win.setTimeout(() => {
      if (this.view.state.field(held)) this.view.dispatch({ effects: finishGesture.of(null) })
    }, 50)
  }
  update(update: ViewUpdate) {
    if (!this.listeners && update.selectionSet) this.schedule()
    if (update.startState.field(held) && !update.state.field(held)) queueMicrotask(this.syncFocus)
  }
  destroy() {
    this.destroyed = true
    this.listeners?.abort()
    this.win.clearTimeout(this.timer)
    this.win.clearTimeout(this.focusTimer)
    this.view.dom.removeEventListener("focusin", this.checkFocus)
    this.view.dom.removeEventListener("focusout", this.checkFocus)
    this.view.contentDOM.removeEventListener("mousedown", this.start, true)
  }
})

const selectLines = EditorView.mouseSelectionStyle.of((view, event) => {
  if (event.detail !== 3 || event.button) return null
  const pos = view.posAtCoords(event)
  if (pos == null) return null
  let start = pos, initial = view.state.selection
  return {
    get(current, extend, multiple) {
      const end = view.posAtCoords(current)
      if (end == null) return initial
      const anchor = extend ? initial.main.anchor : start
      const a = view.state.doc.lineAt(anchor), b = view.state.doc.lineAt(end)
      const line = end < anchor ? EditorSelection.range(a.to, b.from) : EditorSelection.range(a.from, b.to)
      return multiple ? initial.addRange(line) : EditorSelection.create([line])
    },
    update({ changes }) {
      initial = initial.map(changes)
      start = changes.mapPos(start)
    },
  }
})

function render(view: EditorView, features: readonly PreviewFeature[]) {
  const { state } = view
  if (!features.length) return Decoration.none

  const selection = previewRanges(state)
  const active = selection.map(range => ({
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
        if (isLiteral(state, node.from, node.to)) return false
        // A node spanning multiple visible fragments needs only one decoration.
        if (node.from <= previousEnd) return
        const onLine = active.some(line => line.from < node.to && node.from <= line.to)
        const inSpan = onLine && selection.some(r => r.from <= node.to && node.from <= r.to)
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

// A static preview owns the DOM, but a word jump can still land on a
// hidden closing delimiter inside its Markdown. Ask the same installed
// rules for the two endpoints only. These marks never enter the view.
function sourceEdges(state: EditorState, rules: readonly PreviewFeature[], marks: DecorationSet, range: SelectionRange) {
  const literals = state.facet(literalRanges)
  let extra: Range<Decoration>[] | undefined
  for (const set of literals) {
    if (!set.size) continue
    for (const pos of range.empty ? [range.head] : [range.from, range.to]) {
      set.between(pos, pos, (from, to, { spec }) => {
        const block = spec.previewSource
        if (!block) return
        const edges = extra ??= []
        syntaxTree(state).iterate({ from: pos, to: pos, enter(node) {
          if (node.name === "FencedCode" || node.name === "CodeBlock") return false
          if (node.from < from || node.to > to) return
          // CM's visibleRanges omits replacements of 20 or more
          // characters. Only the syntax touching their edges is visible.
          if (block.to - block.from >= 20 && node.from > block.from && node.to < block.to) return false
          for (const feature of rules) if (feature.reveal === "never") feature.decorate(node, state, edges)
        } })
      })
    }
  }
  return extra?.length ? marks.update({ add: extra, sort: true }) : marks
}

// Keyboard navigation is calculated against the preceding visual layout.
// Snap endpoints before exposing the new line, while we still know which
// delimiters had zero width. Programmatic selections retain their offsets.
function visualRange(state: EditorState, marks: DecorationSet, range: SelectionRange, wrap: boolean, columns: boolean) {
  const line = state.doc.lineAt(range.from)
  let { from, to } = range
  let sharedEnd = false
  const whole = range.empty || line.to < to || from === line.from && to === line.to
  const pending = new Set([range.from, range.to])
  for (const point of pending) {
    marks.between(point, point, (left, right, { spec }) => {
      if (spec.previewHeading && range.empty && !(spec.trailing && range.goalColumn != null)) return
      // Rectangles use Markdown columns even if one of them falls inside
      // the hidden hashes on a different row.
      if (spec.previewHeading && !spec.trailing && (columns || range.from === right) && range.to <= line.to) return
      if (spec.trailing && !range.empty && range.to === right) return
      // A dangling backtick and a hidden definition target have no
      // visible width. Extending within the line still selects the text.
      if ((spec.previewEmptyMark || spec.previewSuffix && (!spec.definition || range.anchor <= left)) &&
          !range.empty && range.to <= line.to) return
      if (spec.previewPrefix || spec.previewSuffix || spec.previewEmptyMark || spec.previewHeading || spec.previewLabel) {
        // A selection starting beside a hidden label excludes that
        // punctuation unless it extends to the end of the line.
        const afterLabel = spec.previewLabel && !whole && range.to < line.to && range.from >= left && range.from <= right
        const edge = spec.previewSuffix || afterLabel ? right : left
        if (from >= left && from <= right) from = edge
        if (to >= left && to <= right) to = edge
        return
      }
      const pair = spec.previewPair
      if (!pair) return
      // Even if a label has no text, the navigation command must not
      // turn an empty caret into a selection of the entire link.
      if (pair.start === pair.end) {
        const edge = point < pair.start ? pair.from : pair.to
        if (from === point) from = edge
        if (to === point) to = edge
        return
      }
      // At a soft wrap the leading delimiters may be at the end of
      // the previous visual line. Respect the boundary chosen by CM.
      if (wrap && point === range.head && (point === pair.start && pair.from > state.doc.lineAt(point).from ||
          point === pair.end && pair.to < state.doc.lineAt(point).to)) return
      const includesText = whole || (from <= pair.start && to >= pair.end &&
        (pair.end !== pair.to || to !== pair.end || to === line.to)) ||
        (pair.from === pair.start && to === line.to) || (pair.from < line.from && to === pair.to)
      if (from >= pair.from && from <= pair.start) from = includesText ? pair.from : pair.start
      else if (from >= pair.end && from <= pair.to &&
          (whole || pair.from >= line.from || from !== pair.end)) from = pair.to
      if (to >= pair.end && to <= pair.to) {
        to = includesText ? pair.to : pair.end
        if (!includesText && range.to < pair.end) sharedEnd = true
      }
      else if (to >= pair.from && to <= pair.start) to = pair.from
    })
    // Consecutive pairs such as ***bold*** share one visible boundary.
    // Revisit each new endpoint at most once.
    pending.add(from)
    pending.add(to)
  }
  // When two pairs close together the visible boundary is before both
  // delimiters, unless the selection covers the enclosing text as well.
  if (sharedEnd) to = range.to
  if (from > to || (from === range.from && to === range.to)) return range
  return range.anchor > range.head ? EditorSelection.range(to, from) : EditorSelection.range(from, to)
}

/** Install once alongside a Markdown language extension. */
export function livePreview(options: {
  features: readonly PreviewFeature[]
  /** Optional styling rules for raw Markdown. Never hide source in these rules. */
  sourceFeatures?: readonly PreviewFeature[]
  mode?: PreviewMode
}): Extension {
  const { features, sourceFeatures = [] } = options
  const rules = (state: EditorState) => previewMode(state) === "source" ? sourceFeatures : features
  const visible = new WeakMap<EditorState, DecorationSet>()
  const plugin = ViewPlugin.fromClass(class {
    decorations
    constructor(view: EditorView) {
      this.decorations = render(view, rules(view.state))
      visible.set(view.state, this.decorations)
    }
    update(update: ViewUpdate) {
      const { state, startState } = update
      if (update.docChanged || update.viewportChanged || previewRanges(state) !== previewRanges(startState) ||
          syntaxTree(state) !== syntaxTree(startState) ||
          previewMode(state) !== previewMode(startState) ||
          state.readOnly !== startState.readOnly) {
        this.decorations = render(update.view, rules(state))
      }
      visible.set(state, this.decorations)
    }
  }, { decorations: value => value.decorations })

  return [
    mode.init(() => options.mode ?? "live"),
    held, activeEditor, gestures, selectLines,
    EditorState.transactionFilter.of(tr => {
      // Home and End explicitly select the source boundary. A vertical
      // arrow reaching the same coordinates still uses the visible text.
      if (tr.docChanged || tr.isUserEvent("select.boundary")) return tr
      const release = tr.effects.some(e => e.is(finishGesture))
      const middle = tr.startState.field(held) === "middle"
      if (release && middle) return tr
      if (!release && (!tr.selection || !tr.isUserEvent("select") || tr.isUserEvent("select.pointer") && !middle)) return tr
      const marks = visible.get(tr.startState)
      if (!marks) return tr
      const features = rules(tr.startState)
      const selection = tr.newSelection
      const columns = (release || middle) && selection.ranges.length > 1
      const ranges = selection.ranges.map(r => {
        const edges = sourceEdges(tr.startState, features, marks, r)
        return edges.size ? visualRange(tr.startState, edges, r, tr.isUserEvent("select.wrap"), columns) : r
      })
      if (ranges.every((r, i) => r === selection.ranges[i])) return tr
      return [tr, { selection: EditorSelection.create(ranges, selection.mainIndex) }]
    }),
    Array.from(new Set([...features, ...sourceFeatures]), feature => feature.theme ?? []),
    plugin,
  ]
}
