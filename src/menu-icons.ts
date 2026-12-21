// Compact outline icons for the editor and table menus. They are built in the
// host document so they also work inside an iframe or shadow root.
const grid = "M2 3H14V13H2Z M2 6.5H14 M2 10H14 M6 3V13"
const copy = "M6 6H14V14H6Z M10 3V2H2V10H3"
const trash = "M2 4H14 M6 4V2H10V4 M4 4L5 14H11L12 4 M7 7V11 M9 7V11"
const clipboard = "M5 3H3V14H13V3H11 M6 2H10V4H6Z"
const az = "M8 6L10 2L12 6 M9 5H11 M8 10H12L8 14H12"
const box = "M2 2H14V14H2Z "
const heading = "M2 3V13 M9 3V13 M2 8H9 "
const paths: Record<string, string> = {
  edit: "M3 10L11 2L14 5L6 13L2 14Z M9 4L12 7",
  editLink: "M5 2H11 M8 2V14 M5 14H11 M4 8H2V4H4 M12 4H14V8H12",
  editTag: "M6 2L4 14 M12 2L10 14 M2 6H14 M2 10H14",
  openLink: "M8 1.5A6.5 6.5 0 1 1 7.99 1.5 M2 8H14 M8 1.5Q3 8 8 14.5Q13 8 8 1.5",
  copyUrl: copy, deleteFootnote: trash, copyImage: copy,
  resetImageSize: "M2 3V7H6 M2 7A6 6 0 1 1 3 12",
  removeImage: "M8 2H2V14H14V7 M2 12L6 8L9 11L11 9L14 12 M10 3H15 M5 5H5.5",
  calloutType: "M2 3H14V11H7L3 14V11H2Z M5 7H11 M8 5V9",
  other: "M3 8H3.5 M7.75 8H8.25 M12.5 8H13", none: "M3 3L13 13 M13 3L3 13",
  heading1: heading + "M12 9L14 8V14", heading2: heading + "M11 9Q14 7 14 10L11 14H15",
  heading3: heading + "M11 8H14L12 11Q16 10 14 14H11", heading4: heading + "M13 8L11 12H15 M14 10V14",
  heading5: heading + "M14 8H11V11Q15 10 14 13Q13 15 11 14", heading6: heading + "M14 8Q10 10 11 13Q14 16 14 12Q14 10 11 11",
  body: "M2 3H14 M2 8H12 M2 13H10", quote: "M2 4H7V9L4 13 M9 4H14V9L11 13 M2 4V9H7 M9 4V9H14",
  bulletList: "M2 3H3 M2 8H3 M2 13H3 M6 3H14 M6 8H14 M6 13H14",
  orderedList: "M2 3L3 2V6 M2 10H4L2 14H4 M7 4H14 M7 12H14",
  taskList: "M2 3L4 5L7 2 M2 11L4 13L7 10 M9 4H14 M9 12H14",
  table: grid, callout: "M2 3H14V11H7L3 14V11H2Z M8 5V7 M8 9H8.1",
  footnote: "M2 9L7 14 M7 9L2 14 M9 4L11 2V7 M4 2H2V6 M13 2H15V6",
  divider: "M2 8H14 M6 3H10 M6 13H10",
  codeBlock: "M3 2H13V14H3Z M7 6L5 8L7 10 M9 6L11 8L9 10",
  row: grid, column: grid, copy, duplicateRow: copy, duplicateColumn: copy,
  removeRow: trash, removeColumn: trash, delete: trash,
  up: "M8 14V2 M3 7L8 2L13 7", down: "M8 2V14 M3 9L8 14L13 9",
  left: "M14 8H2 M7 3L2 8L7 13", right: "M2 8H14 M9 3L14 8L9 13",
  addRowAbove: box + "M2 6H14 M6 11L8 9L10 11",
  addRow: box + "M2 10H14 M6 5L8 7L10 5",
  addColumnBefore: box + "M6 2V14 M11 6L9 8L11 10",
  addColumn: box + "M10 2V14 M5 6L7 8L5 10",
  alignLeft: "M2 3H14 M2 8H10 M2 13H12", alignCenter: "M2 3H14 M4 8H12 M3 13H13",
  alignRight: "M2 3H14 M6 8H14 M4 13H14",
  ascending: "M3 2V13 M1 11L3 13L5 11 " + az,
  descending: "M3 14V3 M1 5L3 3L5 5 M8 2H12L8 6H12 M8 14L10 10L12 14 M9 13H11",
  format: "M7 8L12 2Q14 1 14 4L9 10 M8 9Q4 6 3 12L2 14Q10 14 8 9",
  bold: "M4 2H9A3 3 0 0 1 9 8H4Z M4 8H10A3 3 0 0 1 10 14H4Z",
  italic: "M6 2H13 M3 14H10 M10 2L6 14",
  strikethrough: "M12 4C10 1 4 2 4 5 M2 8H14 M10 8C16 12 7 16 4 12",
  code: "M4 5L1 8L4 11 M12 5L15 8L12 11 M10 2L6 14",
  highlight: "M11 2L14 5L8 11L5 8Z M6 9L3 12H7L8 11 M2 14H14",
  comment: "M3 13L13 3 M6 4A2 2 0 1 1 2 4A2 2 0 1 1 6 4 M14 12A2 2 0 1 1 10 12A2 2 0 1 1 14 12",
  clearFormatting: "M6 14L2 10L10 2L14 6L6 14H14 M5 7L9 11",
  clear: "M2 4H14V13H2Z M6 7L10 11 M10 7L6 11",
  link: "M6 6L9 3A3 3 0 0 1 13 7L10 10 M10 10L7 13A3 3 0 0 1 3 9L6 6 M5 11L11 5",
  externalLink: "M9 2H14V7 M14 2L7 9 M6 3H2V14H13V10",
  paragraph: "M8 14V3H13 M11 3V14 M8 3H6A3 3 0 0 0 6 9H8",
  insert: "M2 3H12 M2 8H7 M2 13H7 M9 10H15 M12 7V13",
  cut: "M6 5A2 2 0 1 1 2 5A2 2 0 1 1 6 5L14 13 M6 11A2 2 0 1 1 2 11A2 2 0 1 1 6 11L14 3",
  paste: clipboard + " M5 9L7 11L11 7", pastePlain: clipboard + " M6 8V7H10V8 M8 7V12",
  selectAll: "M2 5V2H5 M7 2H9 M11 2H14V5 M14 7V9 M14 11V14H11 M9 14H7 M5 14H2V11 M2 9V7",
}

export function menuIcon(id: string) {
  const shape = paths[id]
  if (!shape) return
  return (doc: Document) => {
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
}
