import { EditorView } from "@codemirror/view"

export type Appearance = "auto" | "light" | "dark"

/** Keep the preset scoped to this editor even when other themes share a page. */
export function appearance(mode: Appearance) {
  return [
    EditorView.lineWrapping,
    EditorView.theme({
      "&": {
        colorScheme: mode === "auto" ? "light dark" : mode,
        color: "light-dark(#222, #dadada)", backgroundColor: "light-dark(#fff, #1e1e1e)",
        "--cm-lp-space": ".565em", "--cm-lp-guide-offset": "0.95em",
        "--cm-lp-muted": "light-dark(#808080, #777)",
        "--cm-lp-border": "light-dark(#dedede, #363636)",
        "--cm-lp-accent": "light-dark(#7852ee, #a88bfa)",
        "--cm-lp-interactive": "light-dark(#7852ee, #8b5cf6)",
        "--cm-lp-selection": "light-dark(color-mix(in srgb, var(--cm-lp-interactive) 20%, transparent), color-mix(in srgb, var(--cm-lp-interactive) 33%, transparent))",
      },
      ".cm-scroller": {
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        fontSize: "16px", lineHeight: "1.5", letterSpacing: "normal",
      },
      ".cm-content": {
        caretColor: "currentColor",
      },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: "currentColor" },
      ".cm-content::selection, .cm-content ::selection, .cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
        backgroundColor: "var(--cm-lp-selection)",
      },
      ".cm-content .cm-lp-bullet::selection": { backgroundColor: "transparent" },
      ".cm-lp-mark": { color: "var(--cm-lp-muted)" },
      ".cm-lp-comment": { color: "var(--cm-lp-muted)", opacity: "1" },
      ".cm-lp-indent, .cm-lp-guides::before": { fontFamily: "ui-monospace, monospace", fontSize: "0.94em", lineHeight: "1" },
      ".cm-lp-link-icon::after": {
        content: '"↗"', fontSize: "0.78em", color: "var(--cm-lp-muted)", marginInlineStart: "0.12em",
        verticalAlign: "0.12em", display: "inline-block",
      },
    }, { dark: mode === "dark" }),
  ]
}
