// A document selection can expose the shadow host as both endpoints.
// Use the selection in the element's own tree when the browser supports it.
// Resolve the root on every gesture so a host can also reparent the editor.
export function nativeSelection(element: Element) {
  const root = element.getRootNode() as Node & { getSelection?(): Selection | null }
  return root.getSelection?.() ?? element.ownerDocument.getSelection()
}

// Chrome's ShadowRoot selection can collapse to the first selectable
// sibling when a drag crosses cells with user-select:none. The composed
// range still has the actual endpoints inside the root.
export function nativeRange(element: Element, selection: Selection | null) {
  const root = element.getRootNode()
  if (root.nodeType === 11 && "host" in root) {
    const doc = element.ownerDocument
    const span = doc.getSelection()?.getComposedRanges?.({ shadowRoots: [root as ShadowRoot] })[0]
    if (span && root.contains(span.startContainer) && root.contains(span.endContainer)) {
      const range = doc.createRange()
      range.setStart(span.startContainer, span.startOffset)
      range.setEnd(span.endContainer, span.endOffset)
      return range
    }
  }
  return selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
}
