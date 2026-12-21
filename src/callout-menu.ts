import type { ChangeSpec } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { blockMenus } from "./block-menu.js"
import { closePopup, trackPopup, type MenuItem } from "./menu.js"

const common = ["info", "important", "tip", "success", "question", "warning", "example", "quote"]

export function calloutIcon(doc: Document, shape: string) {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("aria-hidden", "true")
  const path = doc.createElementNS(svg.namespaceURI, "path")
  path.setAttribute("d", shape)
  svg.append(path)
  return svg
}

function chooseType(view: EditorView, names: string[], choose: (type: string) => void) {
  const doc = view.dom.ownerDocument, before = view.state
  const prompt = doc.createElement("dialog")
  prompt.setAttribute("aria-label", "Callout type")
  prompt.className = "cm-lp-type-prompt"
  const input = doc.createElement("input")
  input.placeholder = "Callout type..."
  input.setAttribute("aria-label", "Callout type")
  input.autocomplete = "off"
  input.spellcheck = false
  const list = doc.createElement("div")
  let current = 0, choices: string[] = []
  function dismiss() {
    closePopup(view)
    if (view.dom.isConnected && view.state.doc === before.doc) {
      view.focus()
      view.dispatch({ selection: before.selection })
    }
  }
  function highlight(index: number) {
    if (!choices.length) return
    list.children[current]?.removeAttribute("data-selected")
    current = (index + choices.length) % choices.length
    const option = list.children[current]
    option.setAttribute("data-selected", "")
    option.scrollIntoView({ block: "nearest" })
  }
  function select(index: number) {
    if (!choices[index]) return
    dismiss()
    choose(choices[index])
  }
  function refresh() {
    const value = input.value.trim()
    choices = names.filter(name => name.includes(value.toLowerCase()))
    if (value && !choices.length && !/[\]|\r\n]/.test(value)) choices.push(value)
    list.replaceChildren(...choices.map((type, i) => {
      const row = doc.createElement("button")
      row.type = "button"
      row.textContent = type
      row.onclick = () => select(i)
      row.onpointermove = () => highlight(i)
      return row
    }))
    highlight(0)
  }
  input.oninput = refresh
  input.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === "Enter") select(current)
    else if (event.key === "Escape") dismiss()
    else if (event.key === "ArrowUp") highlight(current - 1)
    else if (event.key === "ArrowDown") highlight(current + 1)
    else return
    event.preventDefault()
  }
  prompt.oncancel = e => { e.preventDefault(); dismiss() }
  prompt.onclick = e => { if (e.target === prompt) dismiss() }
  prompt.append(input, list)
  trackPopup(view, () => { prompt.close(); prompt.remove() })
  view.dom.append(prompt)
  prompt.showModal()
  refresh()
  input.focus()
}

export function calloutMenu(kinds: Record<string, [string, string]>) {
  const names = [...new Set([...common, ...Object.keys(kinds)])]
  return [blockMenus.of((view, target) => {
    // The top-level block is the editing unit even over a nested title.
    const box = target.closest<HTMLElement>(".cm-lp-callout-box[data-from], .cm-lp-callout-notes")
    if (!box) return
    const doc = view.state.doc
    const from = Number(box.dataset.from), to = Number(box.dataset.to)
    const line = doc.lineAt(from)
    const match = /^[ \t]*> ?\[!([^\]|\n]*)/.exec(line.text.slice(from - line.from))
    if (!match) return
    const type = match[1], start = from + match[0].length - type.length
    const valid = () => view.dom.isConnected && view.state.doc === doc && !view.state.readOnly && !view.composing
    const setType = (name: string) => {
      if (!valid() || type === name) return
      // Only replace the name. Metadata, the collapse flag and the title
      // can contain host-specific data that must survive a type change.
      view.dispatch({ changes: { from: start, to: start + type.length, insert: name }, userEvent: "input.callout" })
    }
    const unwrap = () => {
      if (!valid()) return
      const changes: ChangeSpec[] = [{ from, to: Math.min(to, line.to + 1) }]
      for (let n = line.number + 1, last = doc.lineAt(to).number; n <= last; n++) {
        const row = doc.line(n), prefix = /^> ?/.exec(row.text)
        if (prefix) changes.push({ from: row.from, to: row.from + prefix[0].length })
      }
      view.dispatch({ changes, userEvent: "input.callout" })
    }
    const children: MenuItem[] = common.map(name => ({
      id: "callout-" + name, label: name[0].toUpperCase() + name.slice(1), checked: name === type,
      icon(doc) {
        const [shape, color] = kinds[name]
        const svg = calloutIcon(doc, shape)
        svg.style.color = color
        svg.setAttribute("fill", "none")
        svg.setAttribute("stroke", "currentColor")
        svg.setAttribute("stroke-width", "2")
        return svg
      },
      run: () => setType(name),
    }))
    children.push({ id: "other", label: "Other...", run: () => { if (valid()) chooseType(view, names, setType) } },
      { id: "none", label: "None", separatorBefore: true, run: unwrap })
    return {
      target: { kind: "callout", from, to, value: type },
      items: [
        { id: "edit", label: "Edit", run() {
          if (!valid()) return
          view.dispatch({ selection: { anchor: to, head: from }, scrollIntoView: true })
          view.focus()
        } },
        { id: "calloutType", label: "Callout type", children },
      ],
    }
  }), EditorView.baseTheme({
    ".cm-lp-type-prompt": {
      border: "1px solid var(--cm-lp-border,#8884)", padding: "0", margin: "10vh auto auto", position: "fixed",
      borderRadius: "10px", width: "min(90vw,600px)", boxShadow: "0 10px 36px #0003",
      backgroundColor: "light-dark(white,#262626)", color: "inherit", font: "14px system-ui,sans-serif",
    },
    ".cm-lp-type-prompt::backdrop": { backgroundColor: "#0005" },
    ".cm-lp-type-prompt input": { width: "100%", boxSizing: "border-box", padding: "14px 16px", font: "inherit", fontSize: "16px",
      border: "none", borderBottom: "1px solid var(--cm-lp-border,#8884)", background: "transparent", color: "inherit", outline: "none" },
    ".cm-lp-type-prompt div": { overflowY: "auto", maxHeight: "50vh", padding: "8px" },
    ".cm-lp-type-prompt button": { font: "inherit", color: "inherit", width: "100%", display: "block", background: "none",
      border: "none", borderRadius: "4px", padding: "8px", textAlign: "start", cursor: "pointer", overflowWrap: "anywhere" },
    ".cm-lp-type-prompt button[data-selected]": { backgroundColor: "#8883" },
  })]
}
