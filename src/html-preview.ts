import { EditorView, WidgetType } from "@codemirror/view"
import createDOMPurify from "dompurify"
import { flowTags, textTags } from "./html-tags.js"
import { headingStyles } from "./heading-styles.js"
import { outlineIcon } from "./icon.js"
import { activateLink, externalDestination } from "./markers.js"
import { extendNestedSelection, revealOnClick } from "./preview-blocks.js"

export const inlineTags = new Set([...textTags, "br", "wbr"])
export const tags = [...inlineTags, ...flowTags, "button", "thead", "tbody", "tfoot", "tr", "td", "th", "caption"]

function sanitize(doc: Document, html: string, paste: boolean) {
  const purifier = createDOMPurify(doc.defaultView!)
  return purifier.sanitize(html, {
    RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS: paste ? [...tags, "img", "input"] : tags,
    ALLOWED_ATTR: paste ? ["href", "src", "alt", "title", "class", "start", "align", "type", "checked"] : ["open", "href"],
    ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  })
}

export function clean(doc: Document, html: string, view?: EditorView) {
  const fragment = sanitize(doc, html, !view)
  if (view && fragment) {
    // All user-provided attributes are removed before attachment. Rebuild
    // the disclosure state and delegate safe destinations to the host.
    for (const el of Array.from(fragment.querySelectorAll<HTMLElement>("[open],[href],button"))) {
      if (el.hasAttribute("open")) {
        if (el.localName === "details") el.setAttribute("open", "")
        else el.removeAttribute("open")
      }
      const href = el.getAttribute("href")
      el.removeAttribute("href")
      if (el.localName === "a" && href) link(view, el, href)
      if (el.localName === "button") {
        // Never allow a preview button to submit the editor's parent form.
        el.setAttribute("type", "button")
        el.onclick = event => event.stopPropagation()
      }
    }
  }
  return fragment
}

// Inline text is built by the Markdown renderer so emphasis and escaped
// punctuation still work. Read only the attributes used by a preview,
// through the same filter as a full block. Never attach the parsed tag.
export function decorateHTML(element: HTMLElement, token: string) {
  const name = element.localName
  if (name === "button") element.setAttribute("type", "button")
  if (name !== "a" && name !== "details") return
  const tag = sanitize(element.ownerDocument, token, false)?.firstElementChild
  if (tag?.localName !== name) return
  if (name === "details" && tag.hasAttribute("open")) element.setAttribute("open", "")
  const href = tag.getAttribute("href")
  if (name === "a" && href) link(undefined, element, href)
}

function link(view: EditorView | undefined, anchor: HTMLElement, href: string) {
  const url = externalDestination(href, "link")
  if (url) anchor.dataset.lpUrl = url
  else {
    let path: string
    try { path = decodeURIComponent(href).trim() } catch { return }
    if (!path || /^(?:[\w+.-]+:|[/\\])|[\x00-\x1f]/.test(path)) return
    anchor.dataset.lpTarget = path
  }
  // In a table or callout the surrounding widget routes pointer events.
  if (!view) return
  anchor.setAttribute("role", "link")
  anchor.tabIndex = 0
  anchor.onclick = anchor.onauxclick = event => {
    if (event.button <= 1 && activateLink(view, event)) event.stopPropagation()
  }
  anchor.onkeydown = event => {
    if (event.key !== "Enter") return
    event.preventDefault()
    event.stopPropagation()
    const win = anchor.ownerDocument.defaultView!
    anchor.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true,
      metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey }))
  }
}

export class HTMLPreview extends WidgetType {
  constructor(readonly raw: string, readonly block: boolean, readonly nested = false, readonly length = raw.length) { super() }
  eq(other: HTMLPreview) {
    return this.raw === other.raw && this.block === other.block && this.nested === other.nested && this.length === other.length
  }
  ignoreEvent(event: Event) {
    // At either boundary the browser places its caret outside the widget.
    // Use CM's drag tracking there so revealing the HTML doesn't reset
    // the anchor. A drag inside the element selects rendered text natively.
    if (this.nested) return event.type !== "contextmenu"
    if (this.block || event.type !== "mousedown") return true
    const mouse = event as MouseEvent
    if (mouse.button || mouse.detail !== 1 || mouse.shiftKey) return true
    const box = (mouse.target as Element).closest(".cm-lp-html-inline")
    const point = box?.ownerDocument.caretPositionFromPoint?.(mouse.clientX, mouse.clientY)
    return !box || !point || box.contains(point.offsetNode)
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const box = doc.createElement(this.block ? "div" : "span")
    box.className = this.block ? "cm-lp-html" : "cm-lp-html-inline"
    box.tabIndex = -1
    if (this.block && !this.nested) box.style.marginInline = "6px 2px"
    const fragment = clean(doc, this.raw, view)
    if (fragment?.childNodes.length) box.append(fragment)
    else box.textContent = this.raw
    if (this.nested) return box

    if (this.block) {
      box.onmousedown = event => { extendNestedSelection(view, event) }
      const edit = doc.createElement("button")
      edit.type = "button"
      edit.className = "cm-lp-html-edit"
      edit.setAttribute("aria-label", "Edit this block")
      edit.append(outlineIcon(doc, "M5 4 1 8l4 4m6-8 4 4-4 4M9 2 7 14"))
      edit.onclick = event => {
        event.stopPropagation()
        const from = view.posAtDOM(box)
        view.dispatch({ selection: { anchor: from + this.length, head: from }, scrollIntoView: true })
        view.focus()
      }
      box.append(edit)
    }
    revealOnClick(view, box, this.length)
    return box
  }
}

export const htmlTheme = EditorView.baseTheme({
  ".cm-lp-html-bracket": { color: "var(--cm-lp-muted,#888)" },
  ".cm-lp-html-tag": { color: "light-dark(#e93147,#fb464c)" },
  ".cm-lp-html-attribute": { color: "light-dark(#e0ac00,#e0de71)" },
  ".cm-lp-html-value": { color: "light-dark(#08b94e,#44cf6e)" },
  ".cm-lp-html": { display: "flow-root", position: "relative", whiteSpace: "normal" },
  ".cm-lp-html-inline": { whiteSpace: "normal" },
  ".cm-lp-html-edit": { position: "absolute", insetInlineEnd: "4px", insetBlockStart: "4px",
    display: "flex", padding: "4px 6px", border: "none", background: "transparent", color: "inherit",
    userSelect: "none", opacity: "0", borderRadius: "4px", cursor: "pointer", pointerEvents: "none" },
  ":is(.cm-lp-html,.cm-lp-html-inline,.cm-lp-callout-text) button:not(.cm-lp-html-edit)": { font: "inherit", fontSize: "13px",
    lineHeight: "normal", padding: "4px 12px", border: "none", background: "light-dark(#fff,#333)",
    borderRadius: "8px", color: "inherit", height: "30px", boxShadow: "0 1px 2px #0002" },
  ":is(.cm-lp-html,.cm-lp-html-inline) a[role=link]": { cursor: "pointer" },
  ".cm-lp-html-edit svg": { width: "16px", height: "16px" },
  ".cm-lp-html:hover > .cm-lp-html-edit, .cm-lp-html-edit:focus": { opacity: "1", pointerEvents: "auto" },
  ".cm-lp-html-edit:hover": { backgroundColor: "light-dark(#0001,#fff1)" },
  ".cm-lp-html :is(ul,ol) > li": { paddingBlock: ".075em" },
  ":is(.cm-lp-html,.cm-lp-cell-text,.cm-lp-callout-text) hr": { margin: "0", border: "none", borderBlockStart: "2px solid var(--cm-lp-border,#8885)" },
  ".cm-lp-html table": { borderCollapse: "collapse", lineHeight: "1.3", color: "inherit" },
  ".cm-lp-html :is(td,th)": { padding: "4px 8px", border: "1px solid var(--cm-lp-border,#8885)", minWidth: "4em",
    textAlign: "start", verticalAlign: "top", boxSizing: "border-box" },
  ".cm-lp-html td": { whiteSpace: "break-spaces" },
  ".cm-lp-html th": { fontWeight: "600" },
  ":is(.cm-lp-html,.cm-lp-html-inline,.cm-lp-cell-text) kbd": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: ".875em", padding: ".1em .25em", borderRadius: "4px", backgroundColor: "light-dark(#fafafa,#232323)" },
  ...headingStyles(n => ":is(.cm-lp-html,.cm-lp-callout-text) h" + n, true),
  // An approved block after ordinary prose stays in one selectable CM
  // widget. Contain its last line so the trailing buffer adds no height.
  [".cm-lp-callout-row .cm-lp-callout-text:has(" + [...flowTags].join(",") + ")"]: {
    display: "inline-block", width: "100%", verticalAlign: "bottom",
  },
  ":is(.cm-lp-callout-block,.cm-lp-callout-text) pre": {
    padding: ".75em 1em", marginBlock: "0", background: "light-dark(#fafafa,#232323)", borderRadius: "4px",
  },
  ".cm-lp-callout-text :is(div,p,blockquote,ul,ol,h1,h2,h3,h4,h5,h6)": { marginBlock: "0" },
  ".cm-lp-callout-row:not(.cm-lp-callout-heading,.cm-lp-callout-item) .cm-lp-callout-text :is(div,p,center,article,details.cm-lp-html-closed,blockquote,ul,ol,pre):not(:empty)": {
    marginBlockStart: "1em",
  },
  ".cm-lp-callout-row:not(.cm-lp-callout-heading,.cm-lp-callout-item) .cm-lp-callout-text hr": { marginBlockStart: "1em" },
  ".cm-lp-callout-text :is(h1,h2,h3,h4,h5,h6)": { marginBlockStart: "2.5rem" },
  ".cm-lp-callout-heading .cm-lp-callout-text p:not(:empty)": { marginBlockStart: "1rem" },
  ".cm-lp-callout-row:not(.cm-lp-callout-item) .cm-lp-callout-text .cm-lp-html-followed": { marginBlockEnd: "1rem" },
  ".cm-lp-callout-block .cm-lp-html > :first-child": { marginBlockStart: "0" },
  ".cm-lp-callout-block .cm-lp-html > :last-child": { marginBlockEnd: "0" },
  ":is(.cm-lp-html,.cm-lp-html-inline) :is(b,strong)": { fontWeight: "600" },
  ":is(.cm-lp-html,.cm-lp-html-inline,.cm-lp-callout-text,.cm-lp-cell-text) a:is([data-lp-target],[data-lp-url]), :is(.cm-lp-html,.cm-lp-html-inline) a": { color: "var(--cm-lp-accent,#9870ea)", textDecoration: "underline" },
})
