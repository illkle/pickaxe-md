// In the editor a tab or a complete group of four spaces occupies one
// guide interval. The last one to three spaces keep their normal width.
// Keep the original text so every space still has its own cursor position.
const group = /^(?:\t|    )+/
export function indentParts(text: string) {
  const full = group.exec(text)?.[0] ?? ""
  const tabs = full.split("\t").length - 1
  const spaces = (full.length - tabs) / 4
  return { full, tabs, spaces, depth: spaces + tabs }
}

export function indentWidth(text: string) {
  const { full, tabs, spaces } = indentParts(text)
  const rest = text.slice(full.length).replaceAll("\t", "    ").length
  return `calc(${tabs} * var(--cm-lp-tab, 2.25em) + ${spaces} * var(--cm-lp-group, 1.048em) + ${rest} * .262em)`
}

export function markerWidth(marker: string, task: boolean, source: boolean, active: boolean) {
  const number = /^\d+/.exec(marker)
  const width = number ? number[0].length + "ch + .51em" : marker === "+" ? ".87em" : ".71em"
  const bullet = !source && !active && task && !number ? "0px" : width + (source ? "" : " + .75em")
  return bullet + (task ? active || source ? " + 2.07em" : " + 1.93em" : "")
}
