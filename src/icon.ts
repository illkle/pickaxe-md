// Build in the editor’s document so icons also work in iframes.
export function outlineIcon(doc: Document, shape: string) {
  const ns = "http://www.w3.org/2000/svg"
  const svg = doc.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 16 16")
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", "1.25")
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  const path = doc.createElementNS(ns, "path")
  path.setAttribute("d", shape)
  svg.append(path)
  return svg
}
