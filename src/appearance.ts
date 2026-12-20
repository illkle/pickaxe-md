import { EditorView } from "@codemirror/view"

export type Appearance = "auto" | "light" | "dark"

/** Keep the preset scoped to this editor even when other themes share a page. */
export function appearance(mode: Appearance) {
  return [
    EditorView.lineWrapping,
    EditorView.theme({
      "&": {
        colorScheme: mode === "auto" ? "light dark" : mode,
        color: "light-dark(#222, #dadada)", backgroundColor: "light-dark(#fff, #1c1c1c)",
        "--cm-lp-space": ".565em", "--cm-lp-guide-offset": "0.95em",
        "--cm-lp-muted": "light-dark(#5c5c5c, #b3b3b3)",
        "--cm-lp-faint": "light-dark(#ababab, #666)",
        "--cm-lp-border": "light-dark(#e4e4e4, #333)",
        "--cm-lp-accent": "light-dark(#8a5cf5, #a68af9)",
        "--cm-lp-interactive": "light-dark(#9873f7, #8a5cf5)",
        "--cm-lp-selection": "light-dark(color-mix(in srgb, var(--cm-lp-interactive) 20%, transparent), color-mix(in srgb, var(--cm-lp-interactive) 33%, transparent))",
      },
      ".cm-scroller": {
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        fontSize: "16px", lineHeight: "1.5", letterSpacing: "normal",
      },
      ".cm-content": {
        caretColor: "currentColor", paddingBlock: "0",
      },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: "currentColor" },
      ".cm-content::selection, .cm-content ::selection, .cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
        backgroundColor: "var(--cm-lp-selection)",
      },
      ".cm-content .cm-lp-bullet::selection": { backgroundColor: "transparent" },
      ".cm-lp-mark": { color: "var(--cm-lp-faint)" },
      ".cm-lp-comment": { color: "var(--cm-lp-muted)", opacity: "1" },
      ".cm-lp-indent, .cm-lp-guides::before": { fontFamily: "ui-monospace, monospace", fontSize: "0.94em", lineHeight: "1" },
      ".cm-lp-link-icon::after": {
        content: '"↗"', fontSize: "0.78em", color: "var(--cm-lp-muted)", marginInlineStart: "0.12em",
        verticalAlign: "0.12em", display: "inline-block",
      },
    }, { dark: mode === "dark" }),
  ]
}
