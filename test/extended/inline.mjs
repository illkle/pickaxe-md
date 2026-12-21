import assert from "node:assert/strict"

export async function inline({ t, page, mount, read, selected, head, run, cursor, mode, key, get, example, modifier, point }) {
  await t.test("empty labels keep a visible insertion point and definitions reveal their whole destination", async () => {
    const syntax = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    for (const [label, expected, start, end] of [
      ["[](local.md)", "[]", 0, 2],
      ["[](https://example.test)", "[]", 0, 2],
      ["[][id]", "[]", 0, 2],
      ["[x]()", "x", 3, 5],
      ["[x][]", "x", 3, 5],
      ["[[]]", "[[]]", 0, 2],
      [" [id]: file.md \"title\"", " id ", 7, 22],
    ]) {
      const doc = "x\n\n" + label
      await mount(doc)
      assert.equal(await get(".cm-line").last().textContent(), expected, label)
      await cursor(3 + start)
      await key.press("Shift+" + syntax + "+ArrowRight")
      assert.equal(await selected(), label.slice(start, end))
      assert.equal(await head(), 3 + end)
      await mode("source")
      assert.equal(await get(".cm-line").last().textContent(), label)
      assert.equal(await read(), doc)
    }
    await mount("x\n\n[](local.md)")
    await cursor(4)
    await key.type("name")
    await cursor(0)
    assert.equal(await get(".cm-lp-internal").textContent(), "name")
    assert.equal(await read(), "x\n\n[name](local.md)")
    assert.ok(await run("undo"))
    assert.equal(await read(), "x\n\n[](local.md)")
    await mount("")
    await key.type("[[")
    assert.equal(await read(), "[[]]")
    await key.type("My")
    await get(".cm-tooltip-autocomplete li").first().click()
    assert.equal(await read(), "[[My Note#Title|Alias]]")
  })

  await t.test("a newline in a link never hides a line break or disables editing", async () => {
    const doc = "top\n\n[title](local.md)\n\nend"
    await mount(doc)
    await cursor(doc.indexOf("local.md"))
    await key.press("Enter")
    const split = doc.replace("](local", "](\nlocal")
    assert.equal(await read(), split)
    await cursor(0)
    assert.deepEqual(await get(".cm-line").allTextContents(), ["top", "", "title(", "local.md)", "", "end"])
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), split.split("\n"))
    await mode("live")
    assert.ok(await run("undo"))
    assert.equal(await read(), doc)
    await cursor(0)
    await get(".cm-lp-internal").click()
    assert.ok(await page.evaluate(() => events.some(e => e.path === "local.md")))

    for (const [markdown, visible] of [
      ["[one\ntwo](url)", "[one\ntwo](url)"],
      ["[t](x\n)", "t(x\n)"],
      ["[t](x\n 'title')", "t(x\n 'title')"],
      ["[one\n **two**](url)", "[one\n two](url)"],
      ["[ref][id\nother]", "ref[id\nother]"],
      ["[a](\n  https://a\n)", "a(\n  https://a\n)"],
    ]) {
      const original = "top\n\n" + markdown + "\n\nend"
      await mount(original)
      assert.deepEqual(await get(".cm-line").allTextContents(), ["top", "", ...visible.split("\n"), "", "end"])
      await mode("source")
      assert.deepEqual(await get(".cm-line").allTextContents(), original.split("\n"))
      await mode("live")
      assert.equal(await read(), original)
    }
  })

  await t.test("footnotes after a paragraph, unfinished notes and nested link brackets keep distinct targets", async () => {
    const doc = "Intro\n\nword[^item]\n[^item]:**answer**\n    details\n\n  [^other]: outside\n\n^[a [link](https://a) and [[t|alias]] with `]` and \\] here]\n\n^[unfinished *text*\nnext"
    await mount(doc)
    const line = i => get(".cm-line").nth(i).textContent()
    assert.equal(await get("[data-definition]").count(), 1)
    assert.equal(await line(3), "itemanswer")
    assert.equal(await line(6), "  [^other]: outside")
    assert.equal(await line(8), "^[a link and alias with ] and ] here]")
    assert.equal(await line(10), "^[unfinished text")
    assert.equal(await get(".cm-lp-note").last().textContent(), "^[unfinished text")
    await get("[data-lp-note]").first().click(modifier)
    assert.equal(await head(), doc.indexOf("[^item]:"))
    assert.equal(await line(3), "[^item]:**answer**")
    await get("[data-definition]").click(modifier)
    assert.equal(await head(), doc.indexOf("[^item]"))
    await cursor(doc.indexOf("alias"))
    assert.equal(await line(8), doc.split("\n")[8])
    await mode("source")
    assert.equal(await read(), doc)
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
  })

  await t.test("tags in styled text reveal the touching delimiters on each side of an italic run", async () => {
    const doc = "x\n\n*a #tag b*\n\n__a #tag__\n\n^[a #tag] and ^[#tag]"
    await mount(doc)
    const line = i => get(".cm-line").nth(i).textContent()
    assert.equal(await line(4), "a tag")
    assert.equal(await line(6), "^[a tag] and ^[#tag]")
    for (const [pos, text] of [[0,"*a #tag b"],[4,"*a #tag b"],[5,"a tag b"],[6,"a tag b"],[7,"a tag b*"],[10,"a tag b*"]]) {
      await cursor(3 + pos)
      assert.equal(await line(2), text)
    }
    await cursor(doc.indexOf("tag__") + 1)
    assert.equal(await line(4), "__a #tag__")
    assert.equal(await read(), doc)
  })

  await t.test("language tokens, disclosure, named and inline notes, images and exact Source", async () => {
    await mount(example)
    assert.equal(await get(".tok-keyword").textContent(), "const")
    assert.equal(await get(".cm-lp-note").count(), 3)
    await get("[data-lp-note]").first().click(modifier)
    assert.equal(await head(), example.indexOf("[^id]:"))
    await get("[data-definition]").click(modifier)
    assert.equal(await head(), example.indexOf("[^id]"))
    await page.waitForFunction(() => document.querySelector(".cm-lp-image img")?.naturalWidth)
    assert.equal(await get(".cm-lp-image img").getAttribute("width"), "240")
    assert.match(await get(".cm-lp-missing").innerText(), /missing.png/)
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), example.split("\n"))
    assert.equal(await read(), example)
    assert.ok(await page.evaluate(() => events.includes("aborted")))
    await mode("live")
    await mount("Start\n\n![Logo|50x60](logo.png)\n\n```\n[[ignore]] [^x] ==text==\n```")
    assert.equal(await get(".cm-lp-image img").getAttribute("height"), "60")
    assert.equal(await get(".cm-lp-internal,.cm-lp-note,.cm-lp-highlight").count(), 0)
  })

  await t.test("editing a heading rechecks whether the following indented lines are code", async () => {
    const suffix = "\n    **strong**\n\tand *more*\n\n## Next\n" + "text ".repeat(45)
    const doc = "# Title" + suffix
    const content = () => get(".cm-line").nth(1).textContent()
    await mount(doc)
    assert.equal(await content(), "    **strong**")
    await page.evaluate(() => view.dispatch({ changes: { from: 0, to: 2, insert: "> " }, userEvent: "input" }))
    assert.equal(await content(), "    strong")
    await mode("source")
    assert.equal(await content(), "    **strong**")
    await mode("live")
    assert.equal(await content(), "    strong")
    await run("undo")
    assert.equal(await content(), "    **strong**")
    assert.equal(await read(), doc)
    await run("redo")
    assert.equal(await content(), "    strong")
    for (const [prefix, code] of [["***", false], ["<!-- comment -->", false], ["<div>text</div>", false],
      ["Title\n---", true], ["~~~\ntext\n~~~", true]]) {
      await mount("start\n\n" + prefix + suffix)
      assert.equal(await get(".cm-lp-strong").count() > 0, !code, prefix)
      assert.equal(await read(), "start\n\n" + prefix + suffix)
    }
  })

  await t.test("definitions keep exact indent levels, styled text and short-tab cursor stops", async () => {
    const move = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    for (const label of ["[id]:", "[^id]:"]) {
      const doc = "x\n\n" + label + " **answer**\n\tplain\n\n    *extra*\n     **outside**\nend"
      await mount(doc)
      const rows = get(".cm-line")
      const style = () => rows.evaluateAll(lines => lines.slice(2).map(el => {
        const css = getComputedStyle(el)
        return [css.fontSize, css.textIndent]
      }))
      assert.deepEqual(await rows.allTextContents(), ["x", "", "id answer", "\tplain", "", "    extra", "     outside", "end"])
      const expected = [["14px", "0px"], ["14px", "-31px"], ["14px", "0px"], ["14px", "-31px"], ["16px", "-40px"], ["16px", "0px"]]
      assert.deepEqual(await style(), expected)
      const end = doc.indexOf("\n\t")
      await cursor(end)
      await key.press("Shift+" + move + "+ArrowRight")
      assert.equal(await selected(), "\n\tplain")
      await key.press(move + "+ArrowLeft")
      assert.equal(await head(), end + 1)
      await mode("source")
      assert.deepEqual(await rows.allTextContents(), doc.split("\n"))
      assert.deepEqual(await style(), expected)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a callout under an empty definition previews code and edits exactly its indented source", async () => {
    const body = "    > [!info]+ Top\n    > **child**"
    for (const label of ["[file]:", "[^n]:"]) {
      const prefix = "begin\n\n" + label + "\n"
      const doc = prefix + body + "\n\noutside"
      await mount(doc)
      const block = get(".cm-lp-callout-standalone")
      assert.equal(await block.locator("pre code").textContent(), "> [!info]+ Top\n> **child**\n")
      await block.hover()
      const edit = block.locator(".cm-lp-callout-edit")
      const copy = block.locator("pre button")
      const a = await edit.boundingBox(), b = await copy.boundingBox()
      assert.ok(a && b && (a.x + a.width <= b.x || b.x + b.width <= a.x))
      await edit.click()
      assert.equal(await selected(), body)
      assert.equal(await head(), prefix.length)
      await key.type("replacement")
      assert.equal(await read(), prefix + "replacement\n\noutside")
      await run("undo")
      assert.equal(await read(), doc)
    }
  })

  await t.test("a fence at the quote margin keeps literal lines across implicit and explicit quotes", async () => {
    const doc = "x\n\n> ```js\n**strong**\n> ~~~\n**plain**"
    await mount(doc)
    const rows = get(".cm-line")
    assert.equal(await get(".cm-lp-code-line").count(), 0)
    assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["```js", "**strong**", "~~~"])
    assert.equal(await rows.nth(5).textContent(), "plain")
    await cursor(doc.indexOf("strong"))
    assert.equal(await rows.nth(3).textContent(), "**strong**")
    await mode("source")
    assert.deepEqual(await rows.allTextContents(), doc.split("\n"))
    await mode("live")
    assert.equal(await read(), doc)
  })

  await t.test("quoted backtick runs leave ordinary styles and single-backtick code editable", async () => {
    const doc = "x\n\n> one ``**strong**`` and `code`\n> - ``*italic*``"
    await mount(doc)
    assert.equal(await get(".cm-lp-strong").textContent(), "strong")
    assert.equal(await get(".cm-lp-em").textContent(), "italic")
    assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["code"])
    assert.ok((await get(".cm-line").nth(2).textContent()).includes("``strong``"))
    await cursor(doc.indexOf("strong"))
    assert.ok((await get(".cm-line").nth(2).textContent()).includes("``**strong**``"))
    assert.equal(await read(), doc)
  })

  await t.test("a heading inside an open quoted code span keeps its fold and heading metrics", async () => {
    const doc = "x\n\n> ```\n## Some ##\nAfter\n\nend"
    await mount(doc)
    const start = doc.indexOf("Some"), row = get(".cm-lp-title-2")
    await cursor(doc.indexOf(">"))
    await key.press("ArrowDown")
    assert.equal(await head(), start)
    assert.equal(await row.evaluate(el => getComputedStyle(el).fontSize),
      await row.locator(".cm-lp-code").first().evaluate(el => getComputedStyle(el).fontSize))
    await row.locator(".cm-lp-fold").click()
    assert.deepEqual(await page.evaluate(() => folded()), [[doc.indexOf("\nAfter"), doc.length]])
    await run("unfoldAll")
    await mode("source")
    assert.equal(await row.textContent(), "## Some ##")
    assert.equal(await read(), doc)
  })

  await t.test("indented list fences honor the label width, mixed tabs and lazy prose", async () => {
    for (const [prefix, indent, fenced] of [["   - task", "    ", true], ["   123. wide", "\t  ", true],
      ["- [ ] task", "    ", true], ["- item", " \t", false], ["  - item\nlazy", "    ", false], ["****", "    ", false]]) {
      const doc = prefix + "\n" + indent + "```js\n**strong**\n" + indent + "```\nAfter"
      await mount(doc)
      await cursor(doc.length)
      assert.equal(await get(".cm-lp-code-line").count(), fenced ? 3 : 0, doc)
      assert.equal(await get(".cm-lp-strong").count(), 0, doc)
      await mode("source")
      assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"), doc)
      assert.equal(await read(), doc)
    }
  })

  await t.test("styles across a quote reveal one row at a time and stop at the right marker", async () => {
    const doc = "x\n\n**first\n> last**word\n\nend"
    await mount(doc)
    const quote = doc.indexOf(">"), end = doc.lastIndexOf("**")
    const rows = get(".cm-line")
    const styles = () => get(".cm-lp-strong").allTextContents()
    assert.deepEqual(await styles(), ["first", "> last"])
    await cursor(doc.indexOf("first"))
    assert.deepEqual((await rows.allTextContents()).slice(2, 4), ["**first", "> lastword"])
    await cursor(quote)
    assert.equal(await rows.nth(3).textContent(), "> lastword")
    for (const [anchor, head] of [[quote, end], [end, quote]]) {
      await page.evaluate(selection => view.dispatch({ selection }), { anchor, head })
      assert.equal(await selected(), "> last")
      assert.deepEqual((await rows.allTextContents()).slice(2, 4), ["first", "> last**word"])
    }
    await cursor(0)
    await page.evaluate(() => view.dispatch({ changes: { from: 3, to: 5 }, userEvent: "delete" }))
    assert.deepEqual(await styles(), ["word"])
    await run("undo")
    await cursor(0)
    assert.deepEqual(await styles(), ["first", "> last"])
    await mode("source")
    assert.deepEqual(await rows.allTextContents(), doc.split("\n"))
    assert.deepEqual(await styles(), ["**first", "> last**"])
    assert.equal(await read(), doc)
  })

  await t.test("a shared opener can close inside nested quotes, across blank prefixes and beside another style", async () => {
    const move = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    const doc = "x\n\n***a\n>  \n> > b**c*\n\nend"
    await mount(doc)
    const rows = get(".cm-line")
    assert.equal(await rows.nth(4).textContent(), "> > bc")
    assert.equal(await rows.nth(4).locator(".cm-lp-strong").textContent(), "> > b")
    assert.equal(await rows.nth(4).locator(".cm-lp-em").textContent(), "> > bc")
    await cursor(doc.indexOf(">  "))
    await key.press("Shift+" + move + "+ArrowRight")
    assert.equal(await selected(), ">  ")
    await cursor(doc.indexOf("c*"))
    assert.equal(await rows.nth(4).textContent(), "> > b**c*")
    assert.equal(await read(), doc)
  })

  await t.test("a single space joins the checkbox to the marker and extra spaces preserve the bullet", async () => {
    const doc = "x\n\n- [ ] one\n-  [ ] two\n-\t[ ] three\n\nend"
    await mount(doc)
    const rows = get(".cm-line")
    for (let i = 0; i < 3; i++) {
      const row = rows.nth(i + 2)
      assert.equal(await row.locator(".cm-lp-bullet").count(), i ? 1 : 0)
      await row.locator("input.cm-lp-task").click()
      const at = doc.indexOf(["one", "two", "three"][i]) - 3
      assert.equal(await read(), doc.slice(0, at) + "x" + doc.slice(at + 1))
      await run("undo")
      await cursor(0)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a syntax selection crosses adjacent HTML comments and leaves trailing Markdown independent", async () => {
    const comments = "<!--one--><!--two-->"
    const doc = "x\n\n" + comments + " **bold**\nend"
    const move = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    await mount(doc)
    await cursor(3)
    await key.press("Shift+" + move + "+ArrowRight")
    assert.equal(await selected(), comments)
    assert.equal(await get(".cm-lp-strong").textContent(), "bold")
    await mode("source")
    assert.equal(await get(".cm-lp-strong").textContent(), "**bold**")
    assert.equal(await read(), doc)
  })

  await t.test("inline code keeps its middle inset and a list fence does not add a second inset", async () => {
    const doc = "x\n\nrun ```here\nnormal\nend``` tail\n\n- abc\n  ```js\n  x\n  ```\nend"
    await mount(doc)
    const code = get(".cm-line").nth(3).locator(".cm-lp-code")
    const inset = locator => locator.evaluate(el => parseFloat(getComputedStyle(el).paddingInlineStart))
    await cursor(doc.indexOf("normal"))
    for (const display of ["live", "source"]) {
      await mode(display)
      assert.equal(await code.textContent(), "normal")
      assert.ok(await inset(code) > 0)
      assert.equal(await inset(get(".cm-lp-list-code").nth(1)), 0)
      assert.equal(await read(), doc)
    }
  })
}
