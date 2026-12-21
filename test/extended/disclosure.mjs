import assert from "node:assert/strict"

export async function disclosure({ t, page, mount, read, selected, head, run, cursor, mode, key, get, example, point }) {
  await t.test("nested callout toggles are independent and insertion is undoable", async () => {
    await mount(example)
    const title = get("button.cm-lp-callout-icon")
    const visible = () => get(".cm-lp-callout-box > .cm-line").allTextContents()
    assert.ok(!(await visible()).includes("Hidden content"))
    await get(".cm-lp-callout-title").nth(1).click()
    assert.equal(await head(), 0)
    assert.ok((await visible()).includes("Hidden content"))
    await title.first().click()
    assert.equal(await title.count(), 1)
    await title.first().click()
    assert.ok((await visible()).includes("Hidden content"))
    assert.equal(await read(), example)
    await get(".cm-lp-callout-edit").first().click()
    assert.equal(await selected(), example.slice(example.indexOf("> [!tip]"), example.indexOf("\n\n> [!info]")))
    assert.equal(await title.count(), 0)
    await cursor(example.indexOf("nested example"))
    assert.equal(await title.count(), 0)
    await cursor(0)
    assert.ok((await visible()).includes("Hidden content"))
    await mount("one\ntwo")
    await key.press("ControlOrMeta+a")
    await run("insertCallout")
    assert.equal(await read(), "> [!NOTE]\n> one\n> two")
    assert.equal(await selected(), "NOTE")
    await run("undo")
    assert.equal(await read(), "one\ntwo")
  })

  await t.test("inline HTML stays literal inside the element, sanitized in preview and exact in Source", async () => {
    const raw = "<b onclick='oops()'>**literal** <em>nested</em></b>"
    const doc = "x\n\nBefore " + raw + " and <kbd>K</kbd> <br> <a href='https://invalid.test'>test</a> <i>unfinished"
    await mount(doc)
    const spans = get(".cm-lp-html-inline")
    assert.equal(await spans.count(), 4)
    assert.equal(await spans.first().textContent(), "**literal** nested")
    assert.equal(await spans.locator("b em").textContent(), "nested")
    assert.equal(await spans.locator("[onclick], [href], script, img").count(), 0)
    await spans.first().click()
    await get(".cm-lp-html-source").waitFor()
    assert.equal(await head(), doc.indexOf(raw))
    assert.equal(await selected(), raw)
    await cursor(doc.indexOf("literal"))
    assert.equal(await spans.count(), 3)
    assert.equal(await get(".cm-lp-html-source").textContent(), raw)
    assert.equal(await get(".cm-lp-strong").count(), 0)
    await mode("source")
    assert.equal(await spans.count(), 0)
    assert.equal(await read(), doc)
    await mode("live")
    await cursor(0)
    assert.equal(await spans.count(), 4)
    assert.equal(await read(), doc)
  })

  await t.test("HTML and its comments split the surrounding style and reveal each boundary independently", async () => {
    const doc = "x\n\n**left <em>**literal**</em> right**\n\n==one <!-- test --> two==\n\n**a <i>unfinished**"
    await mount(doc, {appearance:"dark"})
    assert.equal(await get(".cm-lp-html-inline em").textContent(), "**literal**")
    assert.equal(await get(".cm-lp-html-inline em").evaluate(el => getComputedStyle(el).fontWeight), "400")
    assert.deepEqual(await get(".cm-lp-highlight").allTextContents(), ["one ", " two"])
    const raw = get(".cm-lp-html-raw")
    assert.equal(await raw.textContent(), "<i>unfinished**")
    assert.equal(await raw.evaluate(el => getComputedStyle(el).fontWeight), "400")
    const row = get(".cm-line").filter({hasText:"<!-- test -->"})
    await cursor(doc.indexOf("one"))
    assert.equal(await row.textContent(), "==one <!-- test --> two")
    await cursor(doc.indexOf("test"))
    assert.equal(await row.textContent(), "one <!-- test --> two")
    await cursor(doc.indexOf("two"))
    assert.equal(await row.textContent(), "one <!-- test --> two==")
    await mode("source")
    assert.equal(await get(".cm-lp-html-inline").count(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("drags across inline HTML keep the original anchor and the complete source", async () => {
    const tag = "<em>hello world</em>", doc = "above\n\na " + tag + " end\n\nbelow"
    const from = doc.indexOf(tag), to = from + tag.length
    for (const [a, b] of [[from, to], [to, from], [to, 2], [from, doc.length - 2]]) {
      await mount(doc)
      const box = await get(".cm-lp-html-inline em").boundingBox()
      const point = async pos => {
        if (pos === from || pos === to)
          return [box.x + (pos === from ? .75 : box.width - .75), box.y + box.height / 2]
        const target = await page.evaluate(pos => view.coordsAtPos(pos), pos)
        return [target.left, (target.top + target.bottom) / 2]
      }
      await page.mouse.move(...await point(a))
      await page.mouse.down()
      await page.mouse.move(...await point(b), { steps: 6 })
      assert.equal(await get(".cm-lp-html-inline").count(), 1)
      await page.mouse.up()
      await get(".cm-lp-html-source").waitFor()
      await page.waitForTimeout(170)
      assert.deepEqual(await page.evaluate(() => [view.state.selection.main.anchor, view.state.selection.main.head]), [a,b])
      assert.equal(await read(), doc)
    }
  })

  await t.test("an edge click selects the entire inline HTML fragment, unless typing starts first", async () => {
    const doc = "x\n\na <em>hi</em> end"
    const tag = get(".cm-lp-html-inline em")
    for (const x of [1, 5, 11]) {
      await mount(doc)
      await tag.click({ position: { x, y: 7 } })
      await page.waitForFunction(() => !view.state.selection.main.empty)
      assert.deepEqual(await page.evaluate(() => [view.state.selection.main.anchor, view.state.selection.main.head]), [16, 5])
      assert.equal(await selected(), "<em>hi</em>")
      assert.equal(await read(), doc)
    }
    await mount(doc)
    await tag.click({ position: { x: 1, y: 7 } })
    await key.press("ArrowRight")
    await page.waitForTimeout(200)
    assert.equal(await selected(), "")
    assert.equal(await read(), doc)
  })
}
