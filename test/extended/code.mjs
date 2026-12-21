import assert from "node:assert/strict"

export async function code({ t, page, mount, read, selected, head, run, cursor, mode, key, get, example, modifier }) {
  await t.test("HTML comments protect literal lines and release the closing line back to Markdown", async () => {
    const move = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Control" : "Alt")
    for (const prefix of ["", "# title ", "- [ ] ", "> ", "[id]: ", "[^note]: "]) {
      const doc = "x\n\n" + prefix + "<!--one--><!--two\n*literal*\n\n    end--> **after**\n\nlast"
      const end = doc.indexOf("--> **") + 3
      await mount(doc)
      assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["after"], prefix)
      assert.equal(await get(".cm-lp-em").count(), 0, prefix)
      if (prefix === "- [ ] ") assert.equal(await get(".cm-lp-task").count(), 1)
      if (prefix === "# title ") assert.equal(await get(".cm-line").nth(2).locator(".cm-lp-fold").count(), 1)
      await cursor(doc.indexOf("end-->"))
      await key.press("Shift+" + move + "+ArrowRight")
      assert.equal(await selected(), "end-->")
      await cursor(end)
      await key.press("Backspace")
      assert.equal(await get(".cm-lp-strong").count(), 0, prefix)
      assert.equal(await read(), doc.slice(0, end - 1) + doc.slice(end))
      await run("undo")
      await cursor(0)
      assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["after"], prefix)
      await mode("source")
      assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
      assert.equal(await read(), doc)
    }
  })

  await t.test("outdenting a continuation changes the next code boundary while keeping tab offsets", async () => {
    for (const text of ["- a\n  child", "- a\n  - b\n  child", "- [ ] %%a\n  child%%"]) {
      const doc = "x\n\n" + text + "\n\n\t**next**\nend"
      const at = doc.indexOf("  child")
      await mount(doc)
      assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["next"], text)
      await page.evaluate(at => view.dispatch({ changes: { from: at, to: at + 2 }, userEvent: "delete" }), at)
      assert.equal(await read(), doc.replace("  child", "child"))
      assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["**next**"], text)
      assert.equal(await get(".cm-lp-strong").count(), 0)
      await run("undo")
      await cursor(0)
      assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["next"], text)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a numbered label reveals from its first digit through all separator spaces", async () => {
    for (const separator of [" ", "  ", "   "]) {
      const doc = "x\n\n- outer\n    12." + separator + "**inside**"
      const number = doc.indexOf("12.")
      await mount(doc)
      const row = get(".cm-line").last()
      await cursor(number - 1)
      assert.equal(await row.textContent(), "    12." + separator + "inside")
      for (let at = number; at <= doc.indexOf("**"); at++) {
        await cursor(at)
        assert.equal(await row.textContent(), doc.split("\n").at(-1))
      }
      await key.press("Shift+ArrowLeft")
      assert.equal(await selected(), " ")
      assert.equal(await read(), doc)
    }
  })

  await t.test("blank lines restart the first token of indented code", async () => {
    const doc = "x\n\n    text\n    [[literal]]\n\n    [[target]]\nend"
    await mount(doc)
    const row = get(".cm-line").nth(5)
    assert.equal(await row.textContent(), "    target]]")
    await cursor(doc.indexOf("target"))
    assert.equal(await row.textContent(), "    [[target]]")
    await cursor(0)
    assert.equal(await get(".cm-line").nth(3).textContent(), "    [[literal]]")
    assert.equal(await read(), doc)
  })

  await t.test("revealing inline code removes the inset from later spans on that line only", async () => {
    const doc = "x\n\n`one` and `two` and `three`\nnext `four`"
    await mount(doc)
    const padded = () => get(".cm-lp-code:not(.cm-lp-raw-code)").evaluateAll(els =>
      els.map(el => parseFloat(getComputedStyle(el).paddingInlineStart) > 0))
    assert.deepEqual(await padded(), [true, true, true, true])
    await cursor(doc.indexOf("two"))
    assert.deepEqual(await padded(), [true, false, false, true])
    await cursor(doc.indexOf("one"))
    assert.deepEqual(await padded(), [false, false, false, true])
    await cursor(0)
    assert.deepEqual(await padded(), [true, true, true, true])
    assert.equal(await read(), doc)
  })

  await t.test("wiki delimiters in adjacent code paragraphs reveal locally and never become links", async () => {
    const doc = "x\n\n    [[first]]\n\n    [[next|Name]]\nend"
    await mount(doc)
    const row = get(".cm-line").nth(4)
    assert.equal(await row.textContent(), "    [[nextName")
    await cursor(doc.indexOf("    [[next"))
    assert.equal(await row.textContent(), "    [[next|Name]]")
    assert.equal(await get(".cm-line").nth(2).textContent(), "    first]]")
    assert.equal(await get(".cm-lp-internal").count(), 0)
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await read(), doc)
  })

  await t.test("the first token after indented code keeps its brackets without affecting later links", async () => {
    const doc = "x\n\n    code\n[[target]]\n\nnext [[target]]"
    await mount(doc)
    assert.equal(await get(".cm-line").nth(3).textContent(), "[[target]]")
    assert.equal(await get(".cm-line").nth(5).textContent(), "next target")
    await cursor(doc.lastIndexOf("target"))
    assert.equal(await get(".cm-line").nth(5).textContent(), "next [[target]]")
    assert.equal(await read(), doc)
  })

  await t.test("an unindented HTML comment body preserves the list margin on the following code row", async () => {
    const doc = "x\n\n- <!--hi\nx-->\n\n  \t**after**\n\nend"
    await mount(doc)
    const row = get(".cm-line").nth(5)
    assert.equal(await row.textContent(), "  \t**after**")
    assert.equal(await row.evaluate(el => el.classList.contains("cm-lp-list-continuation")), true)
    await cursor(doc.indexOf("\n\nend") + 1)
    await key.press("ArrowUp")
    assert.equal(await head(), doc.indexOf("  \t"))
    assert.equal(await read(), doc)
  })

  await t.test("closing bold in a lazy quote does not reopen it in a nested quote", async () => {
    const doc = "x\n\n**a\n> word**next\n> > z**"
    await mount(doc)
    assert.equal(await get(".cm-line").nth(3).textContent(), "> wordnext")
    assert.equal(await get(".cm-line").nth(4).textContent(), "> > z**")
    assert.deepEqual(await get(".cm-lp-strong").allTextContents(), ["a", "> word"])
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await read(), doc)
  })

  await t.test("indented code recognizes only the first opener and leaves later lines literal", async () => {
    const doc = "    [[target]]\n    [[body]]\n\n    %%word%%\n\n    [^x] label\n    [^y] next"
    await mount(doc)
    assert.deepEqual(await get(".cm-line").allTextContents(),
      ["    target]]", "    [[body]]", "", "    %%word%%", "", "    [^x] label", "    [^y] next"])
    assert.equal(await get(".cm-lp-internal").count(), 0)
    await key.press("Alt+ArrowRight")
    assert.equal(await head(), 4)
    assert.equal(await get(".cm-line").first().textContent(), "    [[target]]")
    await mode("source")
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    await mode("live")
    assert.equal(await read(), doc)

    await mount("    %%word%%")
    assert.equal(await get(".cm-line").textContent(), "    word%%")
    await cursor(4)
    assert.equal(await get(".cm-line").textContent(), "    %%word%%")

    const url = "https://example.test/a"
    await mount("    " + url + " text\n    " + url)
    await cursor(10)
    const link = get(".cm-lp-code[data-lp-url]")
    assert.equal(await link.count(), 1)
    await link.click()
    assert.equal(await head(), 10)
    assert.deepEqual(await page.evaluate(() => events.splice(0)), [url])
    await mode("source")
    await link.click()
    assert.deepEqual(await page.evaluate(() => events.splice(0)), [])
    await link.click(modifier)
    assert.deepEqual(await page.evaluate(() => events.splice(0)), [url])

    await mount("x **a\n b** y")
    await cursor(7)
    assert.equal(await get(".cm-line").last().locator(".cm-lp-strong").first().textContent(), "b**")
    if (await page.evaluate(() => /Mac/.test(navigator.platform))) {
      await key.press("ArrowUp")
      assert.equal(await head(), 1)
    }
  })

  await t.test("fenced code colors, raw HTML and literal text in light and dark editors", async () => {
    const doc = "x\n\n```js\nconst answer = 42\nconsole.log('hello') // comment\n```\n\n<b class='test'>**literal**</b>"
    const colors = selectors => page.evaluate(selectors => selectors.map(selector =>
      getComputedStyle(view.contentDOM.querySelector(selector)).color.match(/\d+/g)
        .map(n => (+n).toString(16).padStart(2, "0")).join("")), selectors)
    for (const [appearance, expected] of [
      ["dark", ["fa99cd", "dadada", "fb464c", "a882ff", "53dfdd", "e0de71", "44cf6e", "666666", "b3b3b3"]],
      ["light", ["d53984", "222222", "e93147", "7852ee", "00bfbc", "e0ac00", "08b94e", "ababab", "5c5c5c"]],
    ]) {
      await mount(doc, { appearance })
      assert.deepEqual(await colors([".cm-lp-language button"]), expected.slice(-1))
      for (const state of ["live", "source"]) {
        await mode(state)
        await cursor(doc.indexOf("literal"))
        assert.deepEqual(await colors([".tok-keyword", ".tok-definition", ".tok-operator", ".tok-number",
          ".tok-variableName:not(.tok-definition)", ".tok-propertyName", ".tok-string", ".tok-comment"]), expected.slice(0, -1))
        assert.deepEqual(await colors([".cm-lp-html-tag", ".cm-lp-html-attribute", ".cm-lp-html-value", ".cm-lp-html-bracket"]),
          [expected[2], expected[5], expected[6], expected[8]])
        assert.equal(await get(".cm-lp-strong").count(), 0)
        assert.equal(await read(), doc)
      }
    }
  })

  await t.test("code info strings use the first language and leave a copy icon for anonymous blocks", async () => {
    const doc = "above\n\n```js {1,2}\nfirst\n```\n\n```\nsecond\n```\n\n```unknown:title\nthird\n```"
    await mount(doc)
    const buttons = get('[aria-label="Copy code"]')
    assert.deepEqual(await buttons.allTextContents(), ["JavaScript", "", "unknown"])
    assert.deepEqual(await buttons.first().evaluate(el => {
      const row = el.closest(".cm-line").getBoundingClientRect(), b = el.getBoundingClientRect()
      return [b.top - row.top, row.right - b.right, b.height]
    }), [6, 6, 26])
    assert.equal(await read(), doc)
  })

  await t.test("partial fences remain editable until a matching close, including after a task", async () => {
    const copy = get('[aria-label="Copy code"]')
    const open = "above\n\n  ```js\n  text\n```\n\n**still code**"
    await mount(open)
    assert.equal(await copy.count(), 0)
    assert.equal(await get(".cm-lp-fence").innerText(), "  ```js")
    assert.equal(await get(".cm-lp-strong").count(), 0)
    const close = open.lastIndexOf("```")
    await page.evaluate(from => view.dispatch({ changes: { from, insert: "  " } }), close)
    assert.equal(await copy.innerText(), "JavaScript")
    assert.equal(await get(".cm-lp-strong").innerText(), "still code")
    assert.ok(await run("undo"))
    assert.equal(await copy.count(), 0)
    assert.equal(await read(), open)

    for (const [prefix, close, shown] of [
      ["  ", "  ", "JavaScript"], ["- ", "", "- JavaScript"], ["1. ", "\t", "1. JavaScript"],
      ["- [ ] ", "    ", " JavaScript"], ["- parent\n  ", "  ", "  JavaScript"],
    ]) {
      const doc = "x\n\n" + prefix + "~~~js\n  text\n\n" + close + "~~~~  \n\ny"
      await mount(doc)
      assert.deepEqual(await get(".cm-lp-fence").allTextContents(), [shown, ""])
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
        value: { writeText: async text => events.push(text) } }))
      await copy.click()
      assert.equal(await page.evaluate(() => events.at(-1)), "  text")
      await page.evaluate(() => view.focus())
      await cursor(doc.indexOf("text"))
      await copy.waitFor({ state: "detached" })
      assert.equal((await get(".cm-lp-fence").allTextContents())[1], close + "~~~~  ")
      await cursor(0)
      assert.equal(await copy.innerText(), "JavaScript")
      await mode("source")
      assert.equal(await copy.count(), 0)
      assert.equal(await read(), doc)
    }
  })

  await t.test("a code body reveals both fences, copying excludes Markdown", async () => {
    await mount(example)
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async text => events.push(text) } }))
    const copy = get('[aria-label="Copy code"]')
    assert.equal(await copy.innerText(), "JavaScript")
    const edges = () => get(".cm-lp-code-line").evaluateAll(els => els.map(el => {
      const style = getComputedStyle(el)
      return [el.offsetHeight, style.borderTopLeftRadius, style.borderBottomLeftRadius,
        style.borderTopRightRadius, style.borderBottomRightRadius]
    }))
    const corners = [[21,"4px","0px","4px","0px"], [21,"0px","0px","0px","0px"], [21,"0px","4px","0px","4px"]]
    assert.deepEqual(await edges(), corners)
    await copy.click()
    assert.equal(await page.evaluate(() => events.at(-1)), "const answer = 42")
    await page.evaluate(() => view.focus())
    await cursor(example.indexOf("answer"))
    await copy.waitFor({ state: "detached" })
    assert.deepEqual(await edges(), corners)
    assert.deepEqual(await get(".cm-lp-fence").allTextContents(), ["```js", "```"])
    await cursor(0)
    assert.equal(await copy.innerText(), "JavaScript")
    assert.equal(await read(), example)
  })
}
