import { EditorView } from "@codemirror/view"

export interface MenuItem {
  readonly id: string
  readonly label: string
  /** Build a fresh decorative element in the editor's document. */
  readonly icon?: (doc: Document) => Element
  readonly disabled?: boolean
  readonly separatorBefore?: boolean
  readonly checked?: boolean
  /** Independent toggles use a checkbox. Exclusive choices default to radio. */
  readonly checkType?: "radio" | "checkbox"
  readonly swatch?: string
  readonly children?: readonly MenuItem[]
  readonly run?: () => void
}

const open = new WeakMap<EditorView, () => void>()

export function closePopup(view: EditorView) {
  const close = open.get(view)
  open.delete(view)
  close?.()
}

export function trackPopup(view: EditorView, close: () => void) {
  closePopup(view)
  open.set(view, close)
}

// Host-rendered and built-in menus share an anchor in viewport CSS pixels.
// Keyboard activation has no pointer event, so anchor it below the target.
export function keyboardMenuEvent(view: EditorView, cell?: HTMLElement) {
  const win = view.dom.ownerDocument.defaultView!
  const rect = cell?.getBoundingClientRect() ?? view.coordsAtPos(view.state.selection.main.head) ??
    view.contentDOM.getBoundingClientRect()
  return new win.MouseEvent("contextmenu", {
    view: win, cancelable: true, clientX: rect.left, clientY: rect.bottom,
  })
}

export function popup(view: EditorView, items: readonly MenuItem[], event: MouseEvent,
  trigger: HTMLElement, kind: "table" | "picker" | "editor", label: string, keyboard: boolean, restoreFocus: () => void) {
  if (!items.length) return

  const doc = trigger.ownerDocument, win = doc.defaultView!
  const controller = new win.AbortController()
  const listen = { capture: true, signal: controller.signal }
  const panels: HTMLElement[] = []
  const keepCaret = kind === "picker" && !keyboard
  function trim(from: number) {
    for (const el of panels.splice(from)) el.remove()
  }
  function close(restore = false) {
    if (controller.signal.aborted) return
    controller.abort()
    trim(0)
    open.delete(view)
    if (restore && trigger.isConnected) restoreFocus()
  }
  trackPopup(view, close)
  // Events crossing a closed shadow root expose only its host to the
  // document. Check the real target from inside each root instead of
  // treating a press on a nested menu item as an outside click.
  function watchRoot(root: Node, child?: Element) {
    const outside = (event: Event) => {
      const path = event.composedPath()
      if (child && path.includes(child)) return
      if (!panels.some(panel => path.includes(panel))) close()
    }
    for (const type of ["pointerdown", "focusin", "scroll"]) root.addEventListener(type, outside, listen)
    if (root instanceof win.ShadowRoot) watchRoot(root.host.getRootNode(), root.host)
  }
  watchRoot(view.dom.getRootNode())
  win.addEventListener("resize", () => close(), listen)
  win.addEventListener("blur", () => close(), { signal: controller.signal })

  function panel(entries: readonly MenuItem[], x: number, y: number, parent?: HTMLButtonElement) {
    const menu = doc.createElement("div")
    const depth = panels.push(menu) - 1
    menu.className = "cm-lp-menu cm-lp-" + kind + "-menu"
    if (kind !== "picker") menu.classList.add("cm-lp-command-menu")
    menu.setAttribute("role", "menu")
    menu.setAttribute("aria-label", parent?.textContent ?? label)
    menu.tabIndex = -1
    // A popover inside a table cell is still a descendant of that cell.
    // Once a command removes the panel, a bubbling click must not place
    // a second caret or select the cell again.
    menu.onclick = menu.onpointerdown = event => event.stopPropagation()
    const buttons: HTMLButtonElement[] = []
    let choice: HTMLButtonElement | undefined
    function choose(button: HTMLButtonElement) {
      choice?.removeAttribute("data-current")
      choice = button
      button.setAttribute("data-current", "")
    }
    function focus(index: number) {
      const enabled = buttons.filter(b => !b.disabled)
      const next = enabled[(index + enabled.length) % enabled.length]
      const target = next ?? menu
      target.focus({ preventScroll: true })
      next?.scrollIntoView({ block: "nearest" })
    }
    function submenu(button: HTMLButtonElement, item: MenuItem, enter: boolean) {
      trim(depth + 1)
      for (const b of buttons) if (b.hasAttribute("aria-expanded")) b.setAttribute("aria-expanded", "false")
      if (!button.disabled && item.children?.length) {
        button.setAttribute("aria-expanded", "true")
        const rect = button.getBoundingClientRect()
        const child = panel(item.children, rect.right + 3, rect.top + 1, button)
        if (enter) child.focus(0)
      }
    }
    for (const item of entries) {
      if (item.separatorBefore && buttons.length) {
        const rule = doc.createElement("div")
        rule.setAttribute("role", "separator")
        menu.append(rule)
      }
      const button = doc.createElement("button")
      button.type = "button"
      button.tabIndex = -1
      button.setAttribute("role", item.checked == null ? "menuitem" : "menuitem" + (item.checkType ?? "radio"))
      if (item.checked != null) button.setAttribute("aria-checked", String(item.checked))
      if (item.swatch) {
        button.classList.add("cm-lp-color-choice")
        button.style.setProperty("--cm-lp-swatch", item.swatch)
      }
      button.dataset.action = item.id
      if (item.icon) {
        const icon = item.icon(doc)
        icon.classList.add("cm-lp-menu-icon")
        icon.setAttribute("aria-hidden", "true")
        button.append(icon)
      }
      button.append(item.label)
      button.disabled = !!item.disabled || (!item.run && !item.children?.length)
      if (item.children?.length) {
        button.setAttribute("aria-haspopup", "menu")
        button.setAttribute("aria-expanded", "false")
      }
      // Opening the menu under a stationary mouse can fire pointerenter.
      // Only a real move should override the keyboard's focused choice.
      button.onpointermove = () => {
        if (button.matches(":focus") && (!item.children?.length || button.getAttribute("aria-expanded") === "true")) return
        if (keepCaret) { choose(button); return }
        if (!button.disabled) button.focus({ preventScroll: true })
        submenu(button, item, false)
      }
      button.onclick = event => {
        if (item.children?.length) submenu(button, item, !event.detail)
        else { close(true); item.run?.() }
      }
      buttons.push(button)
      menu.append(button)
    }
    // A pointer-opened swatch keeps the insertion point focused. Only
    // navigation within the palette is intercepted. Typing remains a
    // normal editor action, including in an embedded cell editor.
    if (keepCaret) {
      menu.onmousedown = e => e.preventDefault()
      view.dom.addEventListener("keydown", e => {
        if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || !view.hasFocus) return
        if (e.key === "Escape") close(true)
        else if (e.key === "Enter") choice?.click()
        else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          const index = choice ? buttons.indexOf(choice) : e.key === "ArrowUp" ? 0 : -1
          choose(buttons[(index + buttons.length + (e.key === "ArrowUp" ? -1 : 1)) % buttons.length])
          choice?.scrollIntoView({ block: "nearest" })
        } else if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
        e.preventDefault()
        e.stopPropagation()
      }, listen)
    }
    menu.onkeydown = e => {
      const current = e.target as HTMLButtonElement
      const index = buttons.filter(b => !b.disabled).indexOf(current)
      if (e.key === "ArrowRight" && current.hasAttribute("aria-haspopup")) current.click()
      else if ((e.key === "ArrowLeft" || e.key === "Escape") && parent) {
        trim(depth)
        parent.setAttribute("aria-expanded", "false")
        parent.focus({ preventScroll: true })
      } else if (e.key === "Escape" || e.key === "Tab") close(true)
      else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
        trim(depth + 1)
        if (current.hasAttribute("aria-expanded")) current.setAttribute("aria-expanded", "false")
        focus(e.key === "Home" ? 0 : e.key === "End" ? -1 : e.key === "ArrowUp" ? Math.max(index, 0) - 1 : index + 1)
      } else return
      e.preventDefault()
      e.stopPropagation()
    }
    // A manual popover escapes overflow and transformed editor ancestors.
    // Keep it in the editor's DOM for theme variables and shadow roots.
    menu.popover = "manual"
    view.dom.append(menu)
    menu.showPopover?.()
    const { width, height } = menu.getBoundingClientRect()
    if (parent && x + width > win.innerWidth) x = parent.getBoundingClientRect().left - width - 3
    menu.style.left = Math.max(4, Math.min(x, win.innerWidth - width - 4)) + "px"
    menu.style.top = Math.max(4, Math.min(y, win.innerHeight - height - 4)) + "px"
    return { focus }
  }
  const rect = keyboard && kind === "picker" ? trigger.getBoundingClientRect() : null
  const root = panel(items, rect?.left ?? event.clientX, rect?.bottom ?? event.clientY)
  if (keyboard) root.focus(0)
  else if (!keepCaret) panels[0].focus({ preventScroll: true })
  return close
}

export const menuTheme = EditorView.baseTheme({
  ".cm-lp-menu": {
    position: "fixed", zIndex: "100", margin: "0", inset: "auto", padding: "5px", minWidth: "min(196px, calc(100vw - 20px))",
    maxWidth: "calc(100vw - 20px)", maxHeight: "calc(100vh - 20px)", overflowY: "auto", overscrollBehavior: "contain",
    border: "1px solid var(--cm-lp-border,#8884)", borderRadius: "10px", boxShadow: "0 6px 24px #0003, 0 2px 6px #0002",
    backgroundColor: "light-dark(#fff,#262626)", color: "inherit", font: "13px/1.35 system-ui,sans-serif", outline: "none",
  },
  ".cm-lp-menu button": {
    display: "flex", justifyContent: "space-between", alignItems: "center", gap: "18px",
    width: "100%", border: "none", background: "transparent", color: "inherit", borderRadius: "5px",
    padding: "6px 9px", textAlign: "start", font: "inherit", cursor: "pointer", overflowWrap: "anywhere",
  },
  ".cm-lp-command-menu": {
    width: "max-content", minWidth: "0", padding: "6px", borderRadius: "8px",
    backgroundColor: "light-dark(#fff,#282828)", borderColor: "light-dark(#ddd,#3f3f3f)",
    font: "13px/1.3 system-ui,sans-serif",
  },
  ".cm-lp-menu.cm-lp-command-menu button": { padding: "4px 8px", gap: "8px", borderRadius: "4px", justifyContent: "flex-start" },
  ".cm-lp-menu-icon": { width: "16px", height: "16px", flex: "none", color: "var(--cm-lp-muted,#888)", pointerEvents: "none" },
  ".cm-lp-menu.cm-lp-command-menu [role=separator]": { margin: "6px -6px" },
  ".cm-lp-menu button:is(:focus, [data-current]), .cm-lp-command-menu button[aria-expanded=true]": { background: "#8883", outline: "none" },
  ".cm-lp-menu button[aria-haspopup]::after": { content: "''", marginInlineStart: "auto", marginInlineEnd: "5px", opacity: ".7", width: "5px",
    height: "5px", border: "solid currentColor", borderWidth: "0 1.5px 1.5px 0", transform: "rotate(-45deg)" },
  ".cm-lp-menu :is([role=menuitemradio], .cm-lp-color-choice)": { justifyContent: "flex-start", gap: "10px" },
  ".cm-lp-menu :is([role=menuitemradio], .cm-lp-color-choice):not(:has(.cm-lp-menu-icon))::before": { content: "''", width: "12px", height: "12px", borderRadius: "50%",
    backgroundColor: "var(--cm-lp-swatch,transparent)", boxShadow: "inset 0 0 0 1px #8883" },
  ".cm-lp-menu [aria-checked=true]::after": { content: "'✓'", marginInlineStart: "auto" },
  ".cm-lp-menu button:disabled": { opacity: ".45", cursor: "default" },
  ".cm-lp-menu [role=separator]": { margin: "4px", borderTop: "1px solid var(--cm-lp-border,#8885)" },
})
