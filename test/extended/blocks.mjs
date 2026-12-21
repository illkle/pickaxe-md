import assert from "node:assert/strict"

export async function blocks({ t, page, mount, read, selected, head, run, cursor, mode, key, get }) {
  await t.test("deleting above previews skips rendered blocks and keeps a newly recognized grid unfocused", async () => {
    for (const [doc, ranges, offsets] of [
      ["1. a\n2. b\n---\n1. c\n2. d", [[9]], [13]],
      ["previous\n***\nnext line", [[8]], [13]],
      ["previous\n***\nnext line", [[9,1]], [1]],
      ["previous\n> [!info]\nnext line", [[8]], [19]],
      ["previous\n > [!tip]- title\n> hidden\nnext line", [[0],[9]], [0]],
      ["previous\n|a|b|\n|---|---|\n|1|2|\nnext line", [[8]], [5]],
    ]) {
      await mount(doc)
      await page.evaluate(ranges => selectRanges(...ranges), ranges)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await key.press("ControlOrMeta+d")
      const actual = await page.evaluate(() => [view.hasFocus, view.state.selection.ranges.map(r => r.head)])
      assert.deepEqual(actual, [true, offsets], doc)
      assert.ok(await run("undo"))
      assert.equal(await read(), doc)
    }
    await mount("previous\n```js\nlet x = 1\n```\nnext line")
    await cursor(8)
    await key.press("Shift+ArrowDown")
    assert.equal(await selected(), "\n```js")
    await mount("above line\n\n<p>Text</p>\n\nbelow line")
    await cursor(26)
    await key.press("Shift+ArrowUp")
    assert.equal(await head(), 24)
  })

  await t.test("callout selection includes indentation and requires a top-level opener", async () => {
    const raw = "  > [!info]\n  > hi"
    const doc = "above\n\n" + raw + "\n\nbelow"
    await mount(doc)
    await cursor(7)
    assert.equal(await get(".cm-lp-callout-box").count(), 0)
    await cursor(6)
    await get(".cm-lp-callout-edit").click()
    assert.equal(await selected(), raw)
    assert.equal(await head(), 7)
    assert.equal(await read(), doc)
    await mount("x\n\n- > [!note]\n  > plain\n\n> > [!tip]\n> > plain")
    assert.equal(await get(".cm-lp-callout-box").count(), 0)
  })

  await t.test("vertical selection follows labels and crosses whole rendered blocks one source line at a time", async () => {
    for (const [text, direction, heads] of [
      ["- foo\n    - b\n    - c\n- d", "Down", [2, 5, 15, 23, 27]],
      ["1. one\n2. two", "Down", [2, 6, 13]],
      ["- [ ] foo\n- [x] **done**", "Down", [2, 9, 13]],
      ["> [!info]- Title\n> body", "Up", [27, 20, 3, 2, 0]],
      ["---", "Up", [7, 3, 2, 0]],
      ["# A **bold** and _em_", "Up", [25, 3, 2, 0]],
      ["`inline code` and `` `literal` ``", "Up", [37, 3, 2, 0]],
    ]) {
      const doc = "x\n\n" + text + "\n\ny"
      const anchor = direction === "Up" ? doc.length : 0
      await mount(doc)
      await cursor(anchor)
      for (const expected of heads) {
        await key.press("Shift+Arrow" + direction)
        assert.deepEqual(await page.evaluate(() => {
          const { anchor, head } = view.state.selection.main
          return [anchor, head]
        }), [anchor, expected], text)
      }
      assert.equal(await read(), doc)
    }
  })

  await t.test("headings use line metrics at column zero and label metrics only inside a bullet", async () => {
    const doc = "above\n\n# abc\td\n\n # Indented\n\n- # Label\n-  # Literal\n\n1. # Number\n\n> # Quote"
    for (const source of [false, true]) {
      await mount(doc)
      if (source) await mode("source")
      const rows = await page.evaluate(() => Array.from(view.contentDOM.children, row => {
        const c = getComputedStyle(row)
        const label = row.querySelector(".cm-lp-heading")
        return [row.innerText, Math.round(parseFloat(c.fontSize)), Math.round(parseFloat(c.paddingTop)),
          label ? Math.round(parseFloat(getComputedStyle(label).fontSize)) : 0]
      }))
      assert.deepEqual(rows[2], [source ? "# abc\td" : "abc\td", 26, source ? 0 : 16, 26])
      assert.deepEqual(rows[4], [source ? " # Indented" : " Indented", 16, 0, 0])
      assert.deepEqual(rows[6], [source ? "- # Label" : "- Label", 16, 1, 26])
      assert.deepEqual(rows[7], ["-  # Literal", 16, 1, 0])
      assert.deepEqual(rows[9], ["1. # Number", 16, 1, 0])
      assert.deepEqual(rows[11], ["> # Quote", 16, 0, 0])
      await cursor(doc.indexOf("abc"))
      const x = await page.evaluate(() => {
        const row = view.state.doc.line(3)
        return view.coordsAtPos(row.to - 1).left - view.coordsAtPos(row.from).left
      })
      assert.ok(Math.abs(x - 78) < 1, String(x))
      assert.equal(await read(), doc)
    }
  })

  await t.test("quote rails follow the current prefix through lazy lines, block starts and lists", async () => {
    const doc = "intro\n\n> > Inner\n> Outer\nlazy\n  # Title\n  paragraph\n\n- item\n  > q\n  next\n\n- > literal\n  after"
    await mount(doc)
    const rails = () => page.evaluate(() => Array.from(view.contentDOM.children, row =>
      row.classList.contains("cm-lp-quote-row") ? getComputedStyle(row, "::after").width : ""))
    const expected = ["", "", "28px", "14px", "14px", "14px", "", "", "", "14px", "14px", "", "", ""]
    assert.deepEqual(await rails(), expected)
    assert.equal(await get(".cm-line").nth(12).locator(".cm-lp-quote-hidden").count(), 0)
    assert.equal(await get(".cm-line").nth(13).evaluate(row => getComputedStyle(row).textIndent), "-24px")
    await cursor(doc.indexOf("Outer"))
    assert.deepEqual(await rails(), expected)
    await key.press("Backspace")
    await run("undo")
    assert.equal(await read(), doc)
    assert.deepEqual(await rails(), expected)
  })

  await t.test("callout headings apply rendered closing rules independently of quoted source", async () => {
    const doc = "outside\n\n> [!info]\n> # One#\n> ## Two ##  \n> Title\n> ===\n\nend"
    await mount(doc)
    const labels = () => get(".cm-lp-callout-box .cm-lp-heading").allTextContents()
    assert.deepEqual(await labels(), ["One#", "Two", "Title"])
    await cursor(doc.indexOf("Two"))
    assert.equal(await get(".cm-lp-heading").count(), 0)
    assert.equal(await get(".cm-line").nth(4).textContent(), "> ## Two ##  ")
    await cursor(0)
    assert.deepEqual(await labels(), ["One#", "Two", "Title"])
    assert.equal(await read(), doc)
  })

  await t.test("dividers reveal only at their marker and a click selects the entire source line", async () => {
    for (const raw of ["---", "  - - -", "> ---", "> * * *"]) {
      const prefix = "before\n\n"
      const doc = prefix + raw + "\n\nafter"
      await mount(doc)
      const rule = get(".cm-lp-rule")
      const left = (await get(".cm-line").first().boundingBox()).x
      const box = await rule.boundingBox()
      assert.equal(box.x - left, 6)
      assert.equal(box.height, 2)
      const firstMark = prefix.length + raw.search(/[-*]/)
      await cursor(firstMark)
      assert.equal(await rule.count(), 0)
      if (firstMark > prefix.length) {
        await cursor(firstMark - 1)
        assert.equal(await rule.count(), 1)
      }
      await cursor(0)
      await page.evaluate(() => view.dispatch({changes: { from: 0, insert: "xx" }}))
      await rule.click()
      assert.equal(await selected(), raw)
      assert.equal(await head(), prefix.length + 2)
      await key.type("z")
      assert.equal(await read(), "xx" + prefix + "z\n\nafter")
      await run("undo")
      assert.equal(await read(), "xx" + doc)
      await mode("source")
      assert.equal(await rule.count(), 0)
    }
    await mount("above\n\n> [!note]\n> Title\n> ---\n\nend")
    assert.equal(await get("hr").count(), 0)
    assert.equal(await get(".cm-lp-h2").textContent(), "Title")
    await cursor(11)
    // An active callout reveals the marker across the entire block.
    assert.equal(await get(".cm-lp-rule").count(), 0)
    assert.equal(await get(".cm-lp-rule-source").innerText(), "> ---")
    await cursor(0)
    assert.equal(await get("hr").count(), 0)
  })

  await t.test("typing Setext promotes only the preceding line and leaves earlier prose intact", async () => {
    const doc = "prior text\nTitle\n"
    for (const source of [false, true]) {
      await mount(doc)
      if (source) await mode("source")
      await cursor(doc.length)
      for (const [press, suffix, level, sameSize] of [
        ["-", "-", 0], ["-", "--", 2, true], ["-", "---", 2, false],
        ["Backspace", "--", 2, true], ["Backspace", "-", 0], ["Backspace", "", 0],
        ["=", "=", 1, true], ["=", "==", 1, true], ["=", "===", 1, false],
      ]) {
        await key.press(press)
        assert.equal(await read(), doc + suffix)
        assert.equal(await head(), doc.length + suffix.length)
        const rows = await page.evaluate(() => [...view.contentDOM.children].map(row => {
          const label = row.querySelector(".cm-lp-heading")
          return [label?.classList.contains("cm-lp-h1") ? 1 : label ? 2 : 0, row.offsetHeight]
        }))
        assert.deepEqual(rows.map(([h]) => h), [0, level, sameSize ? level : 0], suffix)
        if (level) assert.equal(rows[1][1] === rows[2][1], sameSize, suffix)
      }
    }
    await mount("prior text\nTitle\n  ===")
    assert.equal(await get(".cm-lp-h2").textContent(), "Title")
    await mount("- one\n  ---\n- ***\n- [ ] task\n  ___")
    assert.equal(await get(".cm-lp-rule").count(), 0)
  })

  await t.test("a Setext title next to a table stays editable through the second dash and Backspace", async () => {
    const doc = "before\n\n| A | B |\n|---|---|\n| x | y |\n"
    await mount(doc)
    await cursor(doc.length)
    for (const [press, rows] of [["-",2],["-",1],["-",1],["Backspace",1],["Backspace",2]]) {
      await key.press(press)
      assert.equal(await get("tr").count(), rows)
      assert.equal(await head(), (await read()).length)
      assert.equal(await get(".cm-lp-h2").first().count(), rows === 1 ? 1 : 0)
      if (rows === 1) assert.equal(await get(".cm-lp-h2").first().textContent(), "| x | y |")
    }
    await key.press("Backspace")
    assert.equal(await read(), doc)
    await mount("before\n\n| A | B |\n|---|---|\n---")
    assert.equal(await get("table").count(), 0)
    assert.equal(await get(".cm-lp-h2").first().textContent(), "|---|---|")
    assert.ok((await get(".cm-content").textContent()).includes("| A | B |"))
  })
}
