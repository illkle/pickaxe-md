import assert from "node:assert/strict"

export async function html({ t, page, mount, read, selected, head, run, cursor, mode, key, get, example, modifier }) {
  await t.test("inline HTML controls in rendered prose keep only approved state and host link targets", async () => {
    const elements = "<a href='Note%20A' onclick='bad()'>local</a> " +
      "<a href='https://example.com' target='_blank'>web</a> " +
      "<a href='javascript:bad()'>unsafe</a> <button type='submit' autofocus>press</button>"
    const doc = "x\n\n> [!info] Test\n> " + elements +
      "\n>\n> before <details open ontoggle='bad()'><summary>show</summary>body</details>" +
      "\n>\n> <b>denied</b>\n>\n> <div>denied</div>\n\ny"
    await mount(doc, { denyHTML: true })
    const box = get(".cm-lp-callout-box")
    assert.equal(await box.locator("[href],[onclick],[ontoggle],[autofocus],[target]").count(), 0)
    assert.equal(await box.getByText("unsafe").getAttribute("data-lp-url"), null)
    assert.equal(await box.getByText("unsafe").getAttribute("data-lp-target"), null)
    assert.equal(await box.getByText("press").getAttribute("type"), "button")
    assert.match(await box.innerText(), /<b>denied<\/b>/)
    assert.match(await box.innerText(), /<div>denied<\/div>/)
    await box.getByText("local").click()
    await box.getByText("web").press("Enter")
    assert.deepEqual(await page.evaluate(() => events.map(e => e.path ?? e)), ["Note A", "https://example.com"])
    assert.equal(await box.locator("details").evaluate(el => el.open), true)
    await box.locator("summary").click()
    assert.equal(await box.locator("details").evaluate(el => el.open), false)
    await box.getByText("press").click({ modifiers: ["Shift"] })
    assert.equal(await head(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("closing an HTML block leaves the following Markdown paragraph independent", async () => {
    for (const raw of ["<p>Text</p>", "<div>\nText\n</div>", "<div><div>Text</div></div>"]) {
      const doc = "x\n\n" + raw + "\n**next**\n\ny"
      await mount(doc)
      assert.equal(await get(".cm-lp-html").innerText(), "Text")
      assert.equal(await get(".cm-lp-strong").innerText(), "next")
      await cursor(doc.indexOf("Text"))
      assert.equal(await get(".cm-lp-html").count(), 0)
      assert.equal(await get(".cm-lp-strong").innerText(), "next")
      assert.equal(await read(), doc)
    }
  })

  await t.test("editing a standalone HTML element includes its original horizontal whitespace", async () => {
    for (const [line, selection] of [
      ["  <b>abc</b>   "], ["  <div>text</div>   "], ["  <span>X</span> after", "<span>X</span>"],
    ]) {
      const doc = "x\n\n" + line + "\n\ny"
      const raw = selection ?? line
      await mount(doc)
      const widget = get(".cm-lp-html, .cm-lp-html-inline").first()
      await widget.click({ position: { x: 5, y: 8 } })
      await page.waitForFunction(() => !view.state.selection.main.empty)
      assert.equal(await widget.count(), 0)
      assert.equal(await selected(), raw)
      assert.equal(await head(), doc.indexOf(raw))
      await cursor(0)
      await widget.waitFor({ state: "visible" })
      if (!selection) {
        await cursor(doc.indexOf(line))
        assert.equal(await widget.count(), 0)
        await cursor(doc.indexOf(line) + line.length)
        assert.equal(await widget.count(), 0)
      }
      assert.equal(await read(), doc)
    }
  })

  await t.test("a multi-line element may follow prose while literal tag examples stay editable", async () => {
    for (const prefix of ["- ", "> ", "word **bold** ", "## Heading "]) {
      const doc = "before\n\n" + prefix + "<div>\nHello\n</div> tail\n\n**after**"
      await mount(doc)
      assert.equal(await get(".cm-lp-html").innerText(), "Hello")
      assert.equal(await get(".cm-lp-strong").last().innerText(), "after")
      await cursor(doc.indexOf("Hello"))
      assert.equal(await get(".cm-lp-html").count(), 0)
      assert.equal(await read(), doc)
    }
    for (const example of ["\\<div>", "`<div>`"]) {
      const doc = "x\n\nexample " + example + "\n**bold**\n</div>"
      await mount(doc)
      assert.equal(await get(".cm-lp-html").count(), 0)
      assert.equal(await get(".cm-lp-strong").innerText(), "bold")
      assert.equal(await read(), doc)
    }
  })

  await t.test("word selection and deletion use the same boundaries in HTML, comments and embedded languages", async () => {
    const group = process.platform === "darwin" ? "Alt" : "Control"
    for (const [doc, start, word] of [
      ["<div data-attr='one-two'>value</div>", "one-", "two"],
      ["<!-- text -->", "text ", "-->"],
      ["```js\nlet amount = $value\n```", "$", "value"],
    ]) {
      const pos = doc.indexOf(start) + start.length
      for (const active of ["live", "source"]) {
        await mount(doc)
        await mode(active)
        await cursor(pos + word.length)
        await key.press(group + "+Shift+ArrowLeft")
        assert.equal(await selected(), word)
        assert.equal(await head(), pos)
        await cursor(pos + word.length)
        await key.press(group + "+Backspace")
        assert.equal(await read(), doc.slice(0, pos) + doc.slice(pos + word.length))
        assert.ok(await run("undo"))
        assert.equal(await read(), doc)
      }
    }
  })

  await t.test("arrow keys enter wrapped HTML and preserve the anchor across blank lines", async () => {
    const html = "<span>open\n\nword</span>"
    const doc = "above\n" + html + " okay\nbelow"
    await mount(doc)
    await cursor(5)
    await key.press("Shift+ArrowDown")
    assert.equal(await selected(), "\n" + html)
    assert.equal(await head(), 6 + html.length)
    await cursor(doc.length)
    await key.press("ArrowUp")
    assert.equal(await head(), 6 + html.length)
    await cursor(doc.indexOf("okay"))
    await key.press("Home")
    assert.equal(await head(), 6)
    assert.equal(await read(), doc)
  })

  await t.test("HTML breaks split a line, keep the next paragraph styled and reveal at the exact source range", async () => {
    const doc = "x\n\nfirst<hr title='test'>last\n<br>\n<wbr>\n**next**\n<hr />\n**tail**\n\ny"
    await mount(doc)
    assert.equal(await get(".cm-lp-html hr").count(), 1)
    assert.equal(await get(".cm-lp-html hr").evaluate(el => el.offsetHeight), 2)
    assert.equal(await get(".cm-lp-html-inline br").count(), 1)
    assert.equal(await get(".cm-lp-html-inline wbr").count(), 1)
    assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["next", "tail"])
    await get(".cm-lp-html hr").click()
    await get(".cm-lp-html hr").waitFor({ state: "detached" })
    assert.equal(await selected(), "<hr title='test'>")
    assert.equal(await head(), doc.indexOf("<hr"))
    await mode("source")
    assert.equal(await get(".cm-lp-html-inline").count(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("HTML disclosures toggle independently of editing, including the browser's default summary", async () => {
    const raw = "<details open='false' ontoggle='invalid()'>\n<summary>Title</summary>\n\n" +
      "<p open>**body**</p>\n\n</details>"
    const doc = "x\n\n" + raw + " **after**\n\n<details>More</details>\n\ny"
    await mount(doc)
    const details = get(".cm-lp-html details")
    const opened = () => details.evaluateAll(list => list.map(el => el.open))
    assert.deepEqual(await opened(), [true, false])
    assert.equal(await get(".cm-lp-html [ontoggle], .cm-lp-html p[open]").count(), 0)
    assert.equal(await get(".cm-lp-strong").innerText(), "after")
    await details.first().locator("summary").click()
    assert.deepEqual(await opened(), [false, false])
    await key.press("Enter")
    assert.deepEqual(await opened(), [true, false])
    await details.last().click({ position: { x: 8, y: 8 } })
    await page.waitForTimeout(200)
    assert.deepEqual(await opened(), [true, true])
    assert.equal(await head(), 0)
    await details.first().locator("p").click()
    await details.first().locator("p").waitFor({ state: "detached" })
    assert.equal(await selected(), raw)
    assert.equal(await head(), doc.indexOf(raw))
    await cursor(0)
    assert.deepEqual(await opened(), [true, true])
    await get(".cm-lp-html").first().hover()
    await page.getByRole("button", { name: "Edit this block" }).first().click()
    assert.equal(await selected(), raw)
    assert.equal(await read(), doc)
  })

  await t.test("approved HTML delegates destinations to the host without attaching URLs or form actions", async () => {
    const doc = "x\n\nBefore <a href='https://invalid.test/a?b&amp;c'>Web</a> <a href='Local%20note.md'>Note</a>\n\n" +
      "<div href='other'><a href='javascript:void(0)'>No</a><a href='//invalid.test'>External</a>" +
      "<button type='submit' onclick='invalid()'>Preview</button><img src='no.png'></div>\n\ny"
    await mount(doc)
    assert.equal(await get(".cm-content [href], .cm-lp-html [onclick], .cm-lp-html img").count(), 0)
    assert.equal(await get(".cm-content a[role=link]").count(), 2)
    const web = get(".cm-content a").first()
    await web.click()
    await web.click({ button: "middle" })
    await web.focus()
    await key.press("Enter")
    await page.getByText("Note", {exact:true}).click(modifier)
    assert.deepEqual(await page.evaluate(() => events.map(e => e.path ?? e)), [
      "https://invalid.test/a?b&c", "https://invalid.test/a?b&c", "https://invalid.test/a?b&c", "Local note.md",
    ])
    const button = get(".cm-lp-html button").filter({hasText:"Preview"})
    assert.equal(await button.getAttribute("type"), "button")
    await button.click()
    await page.waitForTimeout(200)
    assert.equal(await head(), 0)
    await mode("source")
    assert.equal(await read(), doc)
  })

  await t.test("approved callout HTML uses the host allowlist and never activates attributes", async () => {
    const doc = "x\n\n> [!info] Test\n> <div onclick='alert(1)'>**literal**</div>\n>\n" +
      "> before <span title='raw'>**formatted**</span> after\n\ny"
    await mount(doc)
    const box = get(".cm-lp-callout-box")
    assert.equal(await box.locator(".cm-lp-html").innerText(), "**literal**")
    assert.equal(await box.locator(".cm-lp-strong").innerText(), "formatted")
    assert.equal(await box.locator("[onclick],[title=raw]").count(), 0)
    await cursor(doc.indexOf("Test"))
    assert.equal(await get(".cm-lp-html, .cm-lp-html-inline").count(), 0)
    await cursor(doc.indexOf("after"))
    assert.equal(await get(".cm-lp-html, .cm-lp-html-inline").count(), 0)
    await cursor(doc.indexOf("literal"))
    assert.equal(await box.count(), 0)
    assert.equal(await read(), doc)
  })
}
