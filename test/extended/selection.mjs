import assert from "node:assert/strict"

export async function selection({ t, page, mount, read, selected, head, run, cursor, mode, key, get, point }) {
  await t.test("Shift-click crosses a table edge but extends cell text toward a non-editable block", async () => {
    const doc = "above\n\n> [!note] Title\n> block body\n\nmiddle\n\n| A long | Front |\n| ------ | ----- |\n| Bread  | Honey |\n\nbelow\n\n<div>inside html</div>\n\nlast line"
    const cell = get("td").nth(1)
    for (const [anchor, expected] of [[1,0],[doc.length,5]]) {
      await mount(doc)
      await cursor(anchor)
      await cell.click({ position:{x:23,y:12}, modifiers:["Shift"] })
      assert.deepEqual(await page.evaluate(() => cellState()), ["Honey",expected,expected])
      assert.equal(await read(), doc)
    }
    for (const [box, head] of [[".cm-lp-callout-title",0], [".cm-lp-html",5]]) {
      await mount(doc)
      await cell.click()
      await key.press("Home")
      await key.press("ArrowRight")
      await key.press("ArrowRight")
      await get(box).first().click({ modifiers:["Shift"] })
      assert.deepEqual(await page.evaluate(() => cellState()), ["Honey",2,head])
      assert.equal(await read(), doc)
    }
  })

  await t.test("selecting rendered code survives focus loss and crosses the callout boundary", async () => {
    for (const code of ["> ```text\n> Charlie delta\n> ```", "    Charlie delta"]) {
      const doc = "above\n\n> [!info]+ Heading ^[foot]\n> Alpha **bravo**\n" + code + "\n> Echo\n\nbelow"
      for (const [a, b] of [["Charlie", "delta"], ["bravo", "Charlie"], ["Charlie", "bravo"]]) {
        await mount(doc)
        const source = get("pre code")
        const original = await source.elementHandle()
        const start = await point(a, .35), end = await point(b, .65)
        await page.mouse.move(...start)
        await page.mouse.down()
        await page.mouse.move(...end, { steps: 6 })
        const during = await page.evaluate(() => getSelection().toString())
        await page.mouse.up()
        // The editor updates disclosure after the native drag ends.
        await page.waitForTimeout(100)
        assert.ok(await original.evaluate(node => node.isConnected))
        assert.ok(during.includes(a === "bravo" || b === "bravo" ? "vo" : "lie del"))
        assert.equal(await page.evaluate(() => getSelection().toString()), during)
        assert.equal(await selected(), "")
        assert.equal(await read(), doc)
      }
    }
  })

  await t.test("a drag between callout prose and footnotes preserves native paragraph breaks", async () => {
    const doc = "above\n\n> [!info]+ Heading ^[one]\n> Alpha **bravo**\n> second row\n>\n> delta [^x]\n" +
      "> - bullet\n> > [!tip]+ Nested\n> > inner\n>\n> Omega\n>\n> [^x]: foot **bold**\n\nbelow"
    const start = "Alpha", end = "bold"
    for (const reverse of [false, true]) {
      await mount(doc)
      await get(".cm-lp-callout-notes").waitFor()
      const a = await point(start, .01), b = await point(end, .99)
      await page.mouse.move(...(reverse ? b : a))
      await page.mouse.down()
      await page.mouse.move(...(reverse ? a : b), { steps: 6 })
      await page.mouse.up()
      await page.waitForTimeout(175)
      assert.equal(await page.evaluate(() => getSelection().toString()),
        "Alpha bravo\nsecond row\n\ndelta [2]\n\nbullet\nNested\ninner\n\nOmega\n\none↩︎\nfoot bold")
      assert.equal(await selected(), "")
      assert.equal(await head(), 0)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a hidden Setext underline and local definition keep the following line clickable", async () => {
    const doc = "above\n\n> [!info] Title\n> Heading\n> ---\n>\n> See [^x]\n>\n> [^x]: note\n\nbelow"
    await mount(doc)
    await get(".cm-lp-callout-notes").waitFor()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const [top, expected] = await page.evaluate(() => {
      const pos = view.state.doc.line(view.state.doc.lines).from
      return [view.documentTop + view.lineBlockAt(pos).top, view.contentDOM.lastElementChild.getBoundingClientRect().top]
    })
    assert.ok(Math.abs(top - expected) < 1)
    await page.mouse.click(...await point("below", .98))
    assert.equal(await head(), doc.length)
    assert.equal(await read(), doc)
  })

  await t.test("Shift-click after collapsing a title keeps the native anchor in that title", async () => {
    const doc = "above\n\n> [!info]+ Heading ^[one]\n> Body [^x]\n>\n> [^x]: foot **bold**\n\nbelow"
    await mount(doc)
    await page.mouse.click(...await point("Heading", .01))
    await get(".cm-lp-callout-icon[aria-expanded=false]").waitFor()
    await key.down("Shift")
    try {
      await page.mouse.click(...await point("foot", .98))
    } finally { await key.up("Shift") }
    assert.equal(await page.evaluate(() => getSelection().toString()), "Heading [1]\none↩︎\nfoot")
    assert.equal(await read(), doc)
    assert.equal(await head(), 0)
  })

  await t.test("callout text selection stays native and drags from outside snap to the block edges", async () => {
    const doc = "above\n\n> [!info] Title\n> Body one\n> Body two\n\nbelow"
    const callout = get(".cm-lp-callout-box").first()
    const drag = async (from, to) => {
      await page.mouse.move(...from)
      await page.mouse.down()
      await page.mouse.move(...to, { steps: 5 })
      await page.mouse.up()
    }
    await mount(doc)
    await drag(await point("Body one", .25), await point("Body two", .75))
    await page.waitForTimeout(210)
    assert.equal(await selected(), "")
    assert.match(await page.evaluate(() => getSelection().toString()), /one\nBody/)
    // The block owns the native selection. A copy, cut or paste must
    // never fall through to the cursor in the first line of the note.
    for (const type of ["copy","cut","paste"]) {
      const handled = await page.evaluate(type => {
        const data = new DataTransfer()
        if (type === "paste") data.setData("text/plain", "replacement")
        const event = new ClipboardEvent(type, { bubbles:true, cancelable:true, clipboardData:data })
        document.activeElement.dispatchEvent(event)
        return [event.defaultPrevented, data.getData("text/plain")]
      }, type)
      assert.deepEqual(handled, [false, type === "paste" ? "replacement" : ""])
      assert.equal(await read(), doc)
    }
    for (const command of ["Delete","Backspace","Enter","ArrowDown","Shift+ArrowLeft"]) {
      await key.press(command)
      assert.equal(await read(), doc)
      assert.equal(await head(), 0)
    }
    assert.equal(await callout.count(), 1)
    assert.equal(await read(), doc)
    await mount(doc)
    await page.mouse.dblclick(...await point("Body one", .2))
    await page.waitForTimeout(210)
    assert.equal(await page.evaluate(() => getSelection().toString()), "Body")
    assert.equal(await selected(), "")
    for (const [start, end, position] of [
      ["above", "Title", doc.indexOf(">")], ["above", "Body two", doc.indexOf("\n\nbelow")],
      ["below", "Title", doc.indexOf(">")], ["below", "Body two", doc.indexOf("\n\nbelow")],
    ]) {
      await mount(doc)
      await drag(await point(start), await point(end))
      await callout.waitFor({ state: "detached" })
      assert.equal(await head(), position, start + " to " + end)
      assert.equal(await read(), doc)
    }
    const nested = "above\n\n> [!tip]+ Try\n> Body\n> > [!warning]- Details\n> > nested\n\nbelow more text\n\nend"
    await mount(nested)
    await page.mouse.click(...await point("below", .43))
    assert.equal(await head(), nested.indexOf("below") + 2)
    assert.equal(await read(), nested)
  })

  await t.test("tab stops follow list labels and preserve incomplete indentation groups", async () => {
    for (const source of [false, true]) {
      await mount("a\n \t\tb")
      if (source) await mode("source")
      assert.equal(await get(".cm-lp-indent").count(), 1)
      assert.equal(await get(".cm-line").last().evaluate(row => getComputedStyle(row).textIndent), "-54px")

      const doc = "- a\tb\n  b\tc\n \t- [x] foo"
      await mount(doc)
      if (source) await mode("source")
      assert.deepEqual(await page.evaluate(() => Array.from(view.contentDOM.children, row =>
        [getComputedStyle(row).tabSize, Math.round(row.getBoundingClientRect().height)])),
        [["36px", 26], ["36px", 25], ["4", 24]])
      assert.equal(await get(".cm-lp-task").count(), 0)
      assert.equal(await get(".cm-line").last().evaluate(row => getComputedStyle(row).textIndent), "-53px")
      assert.equal(await read(), doc)
    }
    await mount("_a\n \tb_\nnext")
    await cursor(6)
    await key.press("ArrowDown")
    assert.equal(await head(), 11)
  })

  await t.test("blur conceals markup without changing the selection, direction, source or history", async () => {
    const doc = "# Title\n\n**bold**\n\n> [!info] Sample\n> Here is the body\n\n---\n\n```js\nconst a = 1\n```"
    const ranges = [[3, 3], [15, 11], [doc.indexOf("body"), doc.indexOf("---") + 2], [doc.indexOf("const"), doc.indexOf("const")]]
    const preview = ".cm-lp-callout-box, .cm-lp-rule-row hr, [aria-label='Copy code']"
    const offsets = () => page.evaluate(() => disclosure())
    await mount(doc)
    await page.evaluate(r => selectRanges(...r), ranges)
    for (const source of [false, true]) {
      if (source) await mode("source")
      assert.deepEqual(await offsets(), [ranges, ranges, ranges])
      assert.equal(await get(preview).count(), 0)
      await page.evaluate(() => view.contentDOM.blur())
      await page.waitForFunction(() => disclosure()[2].length === 0)
      assert.deepEqual(await offsets(), [ranges, ranges, []])
      assert.equal(await get(preview).count(), source ? 0 : 3)
      assert.equal(await get(".cm-line").first().innerText(), source ? "# Title" : "Title")
      assert.equal(await get(".cm-line").nth(2).innerText(), source ? "**bold**" : "bold")
      await page.evaluate(() => view.focus())
      assert.deepEqual(await offsets(), [ranges, ranges, ranges])
      assert.equal(await get(preview).count(), 0)
      assert.equal(await get(".cm-line").first().innerText(), "# Title")
      assert.equal(await get(".cm-line").nth(2).innerText(), "**bold**")
      assert.equal(await read(), doc)
      assert.equal(await run("undo"), false)
    }
  })

  await t.test("a native Shift-selection into a callout excludes HTML controls and unrevealed fences", async () => {
    for (const [body, start, expected] of [
      ["<details open><summary>Test</summary>Content</details>", "last line", "\n\nTest\nContent\n\nlas"],
      ["```js\nconst answer = 42\n```", "answer", "\n\nJavaScript\nconst an"],
    ]) {
      const doc = "above\n\n> [!tip] Sample\n> Here is the body\n\n" + body + "\n\nlast line"
      await mount(doc)
      await page.mouse.click(...await point(start, .35))
      await page.waitForFunction(() => disclosure()[1][0][0] === disclosure()[0][0][0])
      const before = await head()
      await key.down("Shift")
      try { await page.mouse.click(...await point("body", .65)) }
      finally { await key.up("Shift") }
      await page.waitForFunction(() => !view.hasFocus && !disclosure()[2].length)
      assert.equal(await page.evaluate(() => getSelection().toString()), expected)
      assert.equal(await selected(), "")
      assert.equal(await head(), before)
      assert.equal(await read(), doc)
    }
  })

  await t.test("word and line selections retain source boundaries beside hidden tags and labels", async () => {
    const syntax = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    for (const [doc, start, shortcut, expected] of [
      ["[^abc]: hello", 8, "Shift+ArrowLeft", 7],
      ["[^abc]: hello", 8, "Shift+ArrowUp", 2],
      ["[^abc]: hello", 8, "Shift+Home", 0],
      ["*a #tag b*", 5, "Shift+End", 10],
      ["*a #tag b*", 5, "Shift+ArrowDown", 9],
      ["*a #tag b*", 5, "Shift+ArrowUp", 1],
      ["*a #tag b*", 5, "Shift+Home", 0],
      ["*a #tag b*", 1, "Shift+ArrowDown", 10],
      ["*a #tag b\n next*", 9, "Shift+ArrowUp", 0],
      ["^[unfinished *note*", 0, syntax + "+ArrowRight", 2],
      ["*a word\n next*", 2, syntax + "+ArrowRight", 7],
      ["*a word\n next*", 12, "Shift+" + syntax + "+ArrowLeft", 9],
      ["[id]: url\nnext", 6, syntax + "+ArrowRight", 9],
      ["next`", 2, syntax + "+ArrowRight", 4],
      ["next`", 2, "Shift+" + syntax + "+ArrowRight", 5],
      ["next`", 2, "End", 5],
    ]) {
      await mount(doc)
      await cursor(start)
      await key.press(shortcut)
      const anchor = shortcut.startsWith("Shift+") ? start : expected
      const range = await page.evaluate(() => {
        const { anchor, head } = view.state.selection.main
        return [anchor, head]
      })
      assert.deepEqual(range, [anchor, expected], JSON.stringify([doc, start, shortcut]))
      assert.equal(await read(), doc)
    }
    await mount("x ***one\n two*** end")
    await cursor(5)
    await key.press("Shift+ArrowDown")
    assert.equal(await page.evaluate(() => view.state.selection.main.anchor), 5)
    assert.equal(await read(), "x ***one\n two*** end")
    await mount("*a word\n next*")
    await cursor(8)
    assert.deepEqual(await get(".cm-line").allTextContents(), ["a word", " next"])
    await key.press("ArrowRight")
    assert.equal(await get(".cm-line").last().textContent(), " next*")
  })
}
