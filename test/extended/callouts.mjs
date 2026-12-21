import assert from "node:assert/strict"

export async function callouts({ t, page, mount, read, selected, head, run, cursor, mode, key, get, example }) {
  await t.test("nested callout boxes keep their outer background, padding and hit area", async () => {
    await mount(example)
    const outer = get(".cm-lp-callout-box").first()
    const nested = outer.locator(".cm-lp-callout-box")
    const measure = async (outerHeight, innerHeight) => {
      const a = await outer.boundingBox(), b = await nested.boundingBox()
      assert.deepEqual([a.height, b.height, b.x - a.x, b.y - a.y, a.width - b.width, a.y + a.height - b.y - b.height].map(Math.round),
        [outerHeight, innerHeight, 24, 89, 36, 28])
    }
    await measure(162, 45)
    const origin = await outer.boundingBox()
    for (const [selector, offset] of [[".cm-lp-code-start",255], [".cm-lp-table table",358], [".cm-lp-html",488]]) {
      const block = await get(selector).boundingBox()
      assert.equal(block.x, origin.x)
      assert.ok(Math.abs(block.y - origin.y - offset) <= 1, selector + " offset " + (block.y - origin.y))
    }
    await nested.locator(".cm-lp-callout-title").click()
    await measure(218, 101)
    await nested.getByText("Hidden content").click()
    await nested.waitFor({ state: "detached" })
    assert.equal(await selected(), example.slice(example.indexOf("> [!tip]"), example.indexOf("\n\n> [!info]")))
    await cursor(0)
    await measure(218, 101)
    await outer.locator(".cm-lp-callout-title").first().click()
    assert.ok(Math.abs((await outer.boundingBox()).height - 44.8) < .1)
    assert.equal(await nested.count(), 0)
    await outer.locator(".cm-lp-callout-title").first().click()
    await measure(218, 101)
    assert.equal(await read(), example)
  })

  await t.test("rendered callout bodies preserve nested list, quote and footnote positions", async () => {
    const box = get(".cm-lp-callout-box")
    for (const [body, height, visible] of [
      ["- Foo\n  next\n  - Child\n    more\n- Bar", 203.9, "Foo next Child more Bar"],
      ["2. a\n3. b\n   9. next\n4. d", 179.9, "a b 9. next d"],
      ["- task\n  > quote\n- next", 185.5, "task quote next"],
      ["> first\n>\n> second\n\nend", 180.8, "first second end"],
      ["> - a\n> - b\n>   - c", 155.9, "a b c"],
      ["# Heading\ntext\n## Second", 0, "Heading text Second"],
      ["a[^a] [^a] %%hidden%% ^id\n\n[^a]: note", 0, "a[1] [1-1]"],
    ]) {
      const doc = "x\n\n> [!info] Test\n> " + body.replaceAll("\n", "\n> ") + "\n\ny"
      await mount(doc)
      if (height) assert.ok(Math.abs((await box.boundingBox()).height - height) < 1, body)
      const content = (await box.innerText()).replace("</>", "").trim().replace(/\s+/g," ")
      assert.equal(content, "Test " + visible)
      await mode("source")
      assert.equal(await box.count(), 0)
      assert.equal(await read(), doc)
      await mode("live")
      assert.equal(await box.count(), 1)
      assert.equal(await read(), doc)
    }
  })

  await t.test("list continuations keep quoted blocks indented and nested disclosures editable", async () => {
    const outer = get(".cm-lp-callout-box").first()
    for (const prefix of ["", "  "]) {
      const doc = "x\n\n> [!info]+ Test\n> - a\n> " + prefix + "> [!note]+ Nested\n> > body\n> - next\n\ny"
      await mount(doc)
      const inner = outer.locator(".cm-lp-callout-box")
      const indent = (await inner.boundingBox()).x - (await outer.boundingBox()).x
      assert.ok(Math.abs(indent - 54.2) < 1)
      assert.ok(Math.abs((await outer.boundingBox()).height - 230.3) < 1)
      assert.equal((await inner.innerText()).trim(), "Nested\nbody")
      await inner.locator(".cm-lp-callout-title").click()
      assert.equal((await inner.innerText()).trim(), "Nested")
      assert.match(await outer.innerText(), /next/)
      await inner.locator("button").press("Enter")
      assert.equal((await inner.innerText()).trim(), "Nested\nbody")
      assert.equal(await read(), doc)
    }
  })

  await t.test("passive callout text resolves local references, escapes and multi-line formatting", async () => {
    const body = "> [!info] **Title** &amp; text\n> **one\n> two** and `a\n> b`\n>\n" +
      "> ==mark== [[Page#Heading]] [site][id] [another](\n> local)\n>\n> [id]: https://example.com\n>\n> **unfinished"
    const doc = "x\n\n" + body + "\n\ny"
    await mount(doc)
    const box = get(".cm-lp-callout-box")
    assert.equal(await box.locator(".cm-lp-callout-title").innerText(), "Title & text")
    assert.equal(await box.locator("b").last().innerText(), "one\ntwo")
    assert.equal(await box.locator("code").innerText(), "a b")
    assert.equal(await box.locator("mark").innerText(), "mark")
    assert.match(await box.innerText(), /\*\*unfinished/)
    const wiki = box.locator('[data-lp-target="Page#Heading"]')
    assert.equal(await wiki.innerText(), "Page > Heading")
    await wiki.click()
    await box.getByText("site").click({ button: "middle" })
    await box.getByText("another").press("Enter")
    assert.deepEqual(await page.evaluate(() => events.map(e => e.path ?? e)), ["Page", "https://example.com", "local"])
    assert.equal(await head(), 0)
    await box.getByText("mark").click({ modifiers: ["Alt"] })
    await box.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await read(), doc)
  })

  await t.test("dedenting two list quotes keeps later offsets valid while markup is unfinished", async () => {
    const raw = "> [!info] test\n> * one\n>   > quote\n>     x\n> before <div>\n>1. ordered\n" +
      "> 1. ordered\n> a==\n> \t> word <b>\n> `"
    const doc = "above\n\n" + raw + "\n\nbelow"
    await mount(doc)
    assert.equal(await get(".cm-lp-callout-box").count(), 1)
    await cursor(doc.indexOf("word"))
    await cursor(0)
    assert.equal(await read(), doc)
    await mode("source")
    assert.equal(await read(), doc)
  })

  await t.test("callout footnotes keep their links, numbering and focus when collapsed", async () => {
    const body = "> [!info]+ Title ^[first]\n> Text[^a] and [^A]\n> > [!tip]+ Inner ^[last]\n> > More\n>\n> [^a]: This is **bold**"
    const doc = "x\n\n" + body + "\n\ny"
    await mount(doc)
    const links = get(".cm-lp-callout-note"), notes = get(".cm-lp-callout-notes")
    assert.deepEqual(await links.allTextContents(), ["[1]", "[2]", "[2-1]", "[3]"])
    assert.equal(await notes.locator("li").count(), 3)
    assert.equal(await notes.locator(".cm-lp-note-back").count(), 4)
    assert.equal(await get(".cm-lp-callout-box .cm-lp-callout-notes").count(), 0)
    await links.nth(1).click({ modifiers: ["Shift"] })
    assert.equal(await head(), 0)
    await links.first().press("Enter")
    assert.deepEqual(await links.allTextContents(), ["[1]"])
    assert.ok(await links.first().evaluate(e => e === document.activeElement))
    assert.equal(await notes.locator("li").count(), 3)
    await notes.locator(".cm-lp-note-back").last().click()
    assert.equal(await head(), 0)
    await notes.locator("b").click()
    await notes.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await head(), 3)
    await cursor(0)
    await key.type("more")
    assert.equal(await notes.locator("li").count(), 3)
    assert.equal(await links.first().getAttribute("data-lp-note-id"), "7-1")
    await mode("source")
    assert.equal(await notes.count(), 0)
    await mode("live")
    assert.equal(await read(), "more" + doc)
  })

  await t.test("an empty callout has no disclosure until it has a body", async () => {
    const title = get(".cm-lp-callout-title")
    for (const suffix of ["", "\n>", "\n>  \n> "]) {
      const doc = "x\n\n> [!info]- Title  " + suffix + "\n\ny"
      await mount(doc)
      assert.equal(await title.innerText(), "Title")
      assert.equal(await title.locator("button.cm-lp-callout-icon").count(), 0)
      await title.click()
      await title.waitFor({ state: "detached" })
      assert.equal(await selected(), doc.slice(3, -3))
      assert.equal(await read(), doc)
    }
  })

  await t.test("callout images share inline text with links and footnotes and cancel stale loads", async () => {
    const body = "> [!note]- **Title**\n> ![[sample.svg|125]] &amp; [[Page#Heading]] ^[text]\n> ![[missing.png]]"
    const doc = "x\n\n" + body + "\n\ny"
    const box = get(".cm-lp-callout-box")
    const toggle = box.locator("button.cm-lp-callout-icon")
    await mount(doc)
    await toggle.click()
    const img = box.locator(".cm-lp-image img")
    assert.equal(await img.count(), 1)
    assert.equal(await img.getAttribute("width"), "125")
    assert.equal(await box.locator(".cm-lp-image-grip,.cm-lp-image-tools").count(), 0)
    assert.match(await box.innerText(), /& Page > Heading \[1\]/)
    assert.match(await box.locator(".cm-lp-missing").innerText(), /missing\.png/)
    await img.click()
    await box.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await read(), doc)
    await mount("x\n\n> [!info]+ Title\n> ![[pending.png]] ^[note]\n\ny", { slow: true })
    await toggle.click()
    assert.deepEqual(await page.evaluate(() => events), ["aborted"])
    await page.evaluate(() => completeImage("invalid"))
    assert.equal(await get(".cm-lp-callout-box img[src]").count(), 0)
    assert.equal(await get(".cm-lp-callout-notes li").count(), 1)
  })

  await t.test("a task inside a callout changes just its own symbol after edits above it", async () => {
    const doc = "x\n\n> [!success] Tasks\n> - [ ] one\n>   - [-] two\n> - [x] last\n\ny"
    const tasks = get(".cm-lp-callout-box input")
    await mount(doc)
    assert.deepEqual(await tasks.evaluateAll(list => list.map(el => el.checked)), [false, true, true])
    await key.type("abc")
    await tasks.nth(1).click()
    assert.equal(await read(), "abc" + doc.replace("[-]", "[ ]"))
    assert.equal(await head(), 3)
    await run("undo")
    assert.equal(await read(), "abc" + doc)
    await cursor(0)
    await tasks.first().click()
    assert.equal(await read(), "abc" + doc.replace("[ ]", "[x]"))
    await mount(doc, { readOnly: true })
    assert.equal(await get(".cm-lp-callout-box input:disabled").count(), 3)
    assert.equal(await read(), doc)
  })

  await t.test("code and tables in a callout support copy and links without taking over outer editing", async () => {
    const body = "> [!note]+ Title\n> > ```js\n> > const a = 1\n> >\n> > a\n> > ```\n>\n" +
      "> | Name | Value |\n> |---|---|\n> | **Hi** | [[Compare]] |"
    const doc = "intro\n\n" + body + "\n\nend"
    const box = get(".cm-lp-callout-box")
    await mount(doc)
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async text => events.push(text) } }))
    assert.equal(await box.locator("pre .tok-keyword").innerText(), "const")
    const pre = box.locator("pre"), copy = pre.locator('[aria-label="Copy code"]')
    await pre.hover()
    const block = await pre.boundingBox(), button = await copy.boundingBox()
    assert.ok(button.y >= block.y && button.y + button.height <= block.y + block.height)
    await copy.click()
    assert.equal(await page.evaluate(() => events[0]), "const a = 1\n\na")
    assert.equal(await box.locator("td").count(), 2)
    assert.equal(await box.locator(".cm-lp-row-handle,.cm-lp-column-handle").count(), 0)
    await box.getByText("Compare").click()
    assert.equal(await page.evaluate(() => events[1].path), "Compare")
    assert.equal(await head(), 0)
    await box.locator("td").first().click()
    await box.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await head(), doc.indexOf(">"))
    assert.equal(await get(".cm-lp-cell-editor").count(), 0)
    await cursor(0)
    await box.locator("pre code").click()
    await box.waitFor({ state: "detached" })
    assert.equal(await selected(), body)
    assert.equal(await read(), doc)
  })

  await t.test("a callout follows lazy text beyond a quoted heading and invalidates reused content", async () => {
    let body = "> [!info]+ Heading\n> ## title\nNext **strong** ^[one]\n> End"
    const doc = () => "x\n\n" + body + "\n\noutside"
    await mount(doc())
    const group = get(".cm-lp-callout-group")
    const strong = group.locator(".cm-lp-callout-text b")
    const note = group.locator(".cm-lp-callout-notes li")
    assert.equal(await group.getAttribute("data-to"), String(body.length + 3))
    assert.equal(await strong.innerText(), "strong")
    assert.match(await note.innerText(), /^one/)
    await page.evaluate(() => {
      const doc = view.state.sliceDoc()
      view.dispatch({ changes: ["strong", "one"].map((text, i) => ({
        from: doc.indexOf(text), to: doc.indexOf(text) + text.length, insert: i ? "two" : "second",
      })) })
    })
    body = body.replace("strong", "second").replace("one", "two")
    assert.equal(await strong.innerText(), "second")
    assert.match(await note.innerText(), /^two/)
    await cursor(body.length + 3)
    assert.equal(await group.count(), 0)
    await cursor(body.length + 4)
    assert.equal(await group.count(), 1)
    await group.locator(".cm-lp-callout-title").click()
    assert.equal(await strong.count(), 0)
    assert.match(await note.innerText(), /^two/)
    await group.locator(".cm-lp-callout-edit").click()
    assert.equal(await selected(), body)
    assert.equal(await read(), doc())
    await mode("source")
    assert.equal(await read(), doc())
  })

  await t.test("a rendered block after a callout stays visible when the title is collapsed", async () => {
    for (const [tail, selector, visible] of [
      ["---\nAfter **bold**", "b", "bold"],
      ["    code\n    next\n> quote", "pre code", "code\nnext"],
      ["word\n==\ntext", ".cm-lp-h1", "word"],
      ["---\n> [!tip]+ Other\n> nested", ".cm-lp-callout-title", "Other"],
    ]) {
      const quote = "> [!info]+ Heading\n> Body\n" + tail
      const doc = "x\n\n" + quote + "\n\ny"
      await mount(doc)
      const group = get(".cm-lp-callout-group")
      const box = group.locator(".cm-lp-callout-box").first()
      const rest = group.locator(".cm-lp-callout-tail")
      assert.equal(await group.getAttribute("data-to"), String(3 + quote.length))
      assert.equal(await box.locator(".cm-lp-callout-tail").count(), 0)
      assert.equal((await rest.locator(selector).innerText()).trim(), visible)
      assert.match(await box.innerText(), /Body/)
      await box.locator(".cm-lp-callout-title").click()
      assert.doesNotMatch(await box.innerText(), /Body/)
      assert.equal((await rest.locator(selector).innerText()).trim(), visible)
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), quote)
      assert.equal(await head(), 3)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a reference definition needs a paragraph boundary in the rendered quote", async () => {
    const box = get(".cm-lp-callout-box")
    const target = box.locator('[data-lp-target="local"]')
    await mount("x\n\n> [!info] T [a]\n> [a]: local\n> [link][a]\n\ny")
    assert.deepEqual(await target.allTextContents(), ["a", "link"])
    for (const continuation of ["[a]: local", "  2. item", "> [!tip]+ nested"]) {
      const body = "> [!info]+ T [a]\n> before\n" + continuation + "\n> after"
      await mount("x\n\n" + body + "\n\ny")
      assert.equal(await box.count(), 1)
      assert.equal(await target.count(), 0)
      assert.equal((await box.innerText()).replace(/\s+/g, " ").trim(),
        "T [a] before " + continuation.replace(/^> /, "").trim() + " after")
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), body)
    }
  })

  await t.test("only an exact underline promotes the previous line inside a callout", async () => {
    const box = get(".cm-lp-callout-box")
    const heading = box.locator(".cm-lp-h2")
    const list = box.locator(".cm-lp-callout-bullet")
    for (const [marker, title, bullet] of [
      ["-", true, false], ["- ", false, true], [" *", false, true], ["--", true, false], ["-- ", false, false],
    ]) {
      const body = "> [!info]+ Test\n> word\n> " + marker + "\nnext"
      await mount("x\n\n" + body + "\n\ny")
      assert.equal(await heading.count(), Number(title), marker)
      assert.equal(await list.count(), Number(bullet), marker)
      if (bullet) assert.equal((await list.innerText()).trim(), "next")
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), body)
    }
  })

  await t.test("rendered note definitions respect paragraphs, hidden code and nested quotes", async () => {
    const box = get(".cm-lp-callout-box")
    const notes = get(".cm-lp-callout-notes li")
    for (const prefix of ["## Part", "---", "```\n> a\n> ```", "> ## Header"]) {
      const body = "> [!info]+ See [^a]\n> " + prefix + "\n> [^a]: response\n> next"
      await mount("x\n\n" + body + "\n\ny")
      assert.equal(await notes.count(), 1, prefix)
      assert.match((await notes.innerText()).replace(/\s+/g, " "), /^response next/)
      assert.doesNotMatch(await box.innerText(), /response/)
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), body)
    }
    await mount("x\n\n> [!info] See [^a]\n> paragraph\n> [^a]: text\n\ny")
    assert.equal(await notes.count(), 0)
    assert.match(await box.innerText(), /text/)
    await mount("x\n\n> [!info] T ^[first]\n> paragraph\n    code ^[literal]\n> text ^[second]\n\ny")
    assert.equal(await notes.count(), 2)
    assert.match(await notes.last().innerText(), /^second/)
    assert.equal((await get(".cm-lp-callout-tail pre code").innerText()).trim(), "code ^[literal]")
  })

  await t.test("quoted fences keep per-line prefixes and a following rule stays a rule", async () => {
    const quote = "> ```js\n> let x = **bold**\n> ```\nAfter"
    const doc = "x\n\n" + quote + "\n\ny"
    await mount(doc)
    for (const value of ["live", "source", "live"]) {
      await mode(value)
      assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["```js", "let x = **bold**", "```"])
      assert.equal(await get(".cm-lp-code-line").count(), 0)
      assert.equal(await get(".cm-lp-quote-hidden").count(), value === "live" ? 3 : 0)
      assert.equal(await read(), doc)
    }
    await cursor(doc.indexOf("let"))
    assert.equal(await get(".cm-lp-quote-hidden").count(), 2)
    assert.equal(await get(".cm-lp-strong").count(), 0)
    await mount("x\n\n> <div>\n> x\n> </div>\n123\n---\nAfter\n\ny")
    assert.equal(await get(".cm-lp-title-line").count(), 0)
    assert.equal(await get(".cm-lp-rule-row").count(), 1)
  })

  await t.test("HTML continuation lines stay outside a callout's disclosure, edit range and notes", async () => {
    const body = "> [!info]+ Heading ^[one]\n> **word** <div onclick='bad()'>start"
    const doc = "x\n\n" + body + "\n> Hello ^[literal]\n> </div>\n\ny"
    const end = 3 + body.length
    await mount(doc)
    const group = get(".cm-lp-callout-group")
    const box = get(".cm-lp-callout-box")
    const after = get(".cm-line").filter({ hasText: "Hello" })
    assert.equal(await group.getAttribute("data-to"), String(end))
    assert.equal(await box.getAttribute("data-to"), String(end))
    assert.equal(await box.locator(".cm-lp-callout-text div").innerText(), "start")
    assert.equal(await box.locator("[onclick]").count(), 0)
    assert.equal(await group.locator(".cm-lp-callout-notes li").count(), 1)
    assert.equal(await after.innerText(), "> Hello ^[literal]")
    await box.locator(".cm-lp-callout-title").click()
    assert.equal(await box.getByText("start").count(), 0)
    assert.equal(await after.innerText(), "> Hello ^[literal]")
    // The title now has native focus. Return to the editor before
    // testing disclosure at the two neighboring Markdown positions.
    await page.evaluate(() => view.focus())
    await cursor(end + 1)
    assert.equal(await group.count(), 1)
    await cursor(end)
    assert.equal(await group.count(), 0)
    await cursor(end + 1)
    await box.locator(".cm-lp-callout-edit").click()
    assert.equal(await selected(), body)
    assert.equal(await head(), 3)
    assert.equal(await read(), doc)
    await mode("source")
    assert.equal(await read(), doc)
  })

  await t.test("a callout stops at its own boundary and applies block HTML rules locally", async () => {
    for (const [body, expected] of [
      ["<div>**first**</div>\n> **next**", "**first** **next**"],
      ["<br>\n> **next**", "**next**"],
      ["</p>\n> **next**", "**next**"],
      ["<span>one\n> two</span> **next**", "one two next"],
      ["<hr>", ""],
    ]) {
      const quote = "> [!info] T\n> " + body
      const doc = "x\n\n" + quote + "\n\n<div>\nOutside\n</div>\n**after**"
      await mount(doc)
      const box = get(".cm-lp-callout-box")
      assert.equal(await box.getAttribute("data-to"), String(3 + quote.length))
      assert.equal((await box.innerText()).replace(/\s+/g, " ").trim(), ("T " + expected).trim())
      assert.equal(await get(".cm-lp-html").last().innerText(), "Outside")
      assert.equal(await get(".cm-lp-strong").last().innerText(), "after")
      if (body === "<hr>") assert.equal(Math.round((await box.boundingBox()).height), 47)
      await box.locator(".cm-lp-callout-edit").click()
      assert.equal(await selected(), quote)
      assert.equal(await read(), doc)
    }
  })
}
