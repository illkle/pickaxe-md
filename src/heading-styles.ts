// Markdown headings and approved HTML headings share the same scale.
// Keep only these metrics in common, so either feature can stand alone.
const sizes = [1.618, 1.462, 1.318, 1.188, 1.076, 1]
const heights = [1.2, 1.2, 1.3, 1.4, 1.5, 1.5]
const spacing = [-.015, -.011, -.008, -.005, -.002, 0]

export function headingStyles(selector: (level: number) => string, html = false) {
  return Object.fromEntries(sizes.map((size, i) => {
    const weight = 700 - i * 20
    return [selector(i + 1), {
      fontSize: size + "em", lineHeight: String(heights[i]), fontWeight: String(weight),
      letterSpacing: spacing[i] ? spacing[i] + "em" : "normal",
      "--cm-lp-strong-weight": String(weight + 200),
      ...(html ? { marginBlock: "calc(1em / " + size + ")" } : { "--cm-lp-heading-scale": String(size) }),
    }]
  }))
}
