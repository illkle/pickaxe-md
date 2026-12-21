import assert from "node:assert/strict"

export async function clipboard({ t, page, mount, read, selected, head, run, cursor, mode, key, get, example }) {
  // Exercise native CM handlers with an isolated transfer. No test reads
  // or replaces the operating system clipboard.
  const transfer = (type, input = {}) => page.evaluate(([type, input]) => {
    const data = new DataTransfer()
    for (const [mime, value] of Object.entries(input)) data.setData(mime, value)
    const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: data })
    document.activeElement.dispatchEvent(event)
    return Object.fromEntries(data.types.map(mime => [mime, data.getData(mime)]))
  }, [type, input])

  await t.test("rich copy keeps Markdown exact and renders only the selected source into portable HTML", async () => {
    const doc = "# **Title**\n\nPara _one_ with ==🟢green== and [[Note#Top|Alias]], ~~old~~, https://example.com and #topic.\n\n- [x] **done**\n- [ ] todo\n\n~~~js\nconst a = 1 < 3\n~~~\n\n> [!note]+ Read me\n> first\n> second\n\n| A | B |\n|---|---:|\n| **bold** | [[Note\\|Text]] |\n\n<details open onclick='bad()'><summary>Test</summary>Body<script>bad()</script></details>\n\nA ^[hello] and [^n]\n\n[^n]: **world**\n\n[Alias][id]\n\n[id]: https://example.org"
    for (const source of [false, true]) {
      await mount("outside\n\n" + doc + "\n\noutside")
      if (source) await mode("source")
      await page.evaluate(end => selectRanges([end, 9]), 9 + doc.length)
      const data = await transfer("copy")
      assert.equal(data["text/plain"], doc)
      assert.equal(data["text/markdown"], doc)
      const html = data["text/html"]
      assert.match(html, /<h1 [^>]+><strong>Title<\/strong><\/h1>/)
      assert.match(html, /<em>one<\/em> with <mark data-highlight="green">green<\/mark>/)
      assert.match(html, /<a href="Note#Top">Alias<\/a>, <del>old<\/del>/)
      assert.match(html, /<a href="#topic">#topic<\/a>/)
      assert.match(html, /<input type="checkbox" checked=""><strong>done<\/strong>/)
      assert.match(html, /<code class="language-js">const a = 1 &lt; 3\n<\/code>/)
      assert.match(html, /data-callout="note".*<p>first<br>\nsecond<\/p>/)
      assert.match(html, /<table>.*<td align="right"><a href="Note">Text<\/a><\/td>/)
      assert.match(html, /<details open=""><summary>Test<\/summary>Body<\/details>/)
      assert.match(html, /<sup><a href="#fn-2">\[2\]<\/a><\/sup>/)
      assert.match(html, /<li id="fn-2"><strong>world<\/strong><\/li>/)
      assert.match(html, /<a href="https:\/\/example.org">Alias<\/a>/)
      assert.doesNotMatch(html, /outside|onclick|<script|bad\(\)|contenteditable|cm-lp-|data-lp-/)
      assert.equal(await selected(), doc)
      assert.equal(await head(), 9)
      assert.equal(await run("undo"), false)
    }
  })

  await t.test("clipboard output filters, read-only cuts and unknown syntax survive the HTML fallback", async () => {
    const doc = "**secret** %%comment%% ~~~? [[custom|x]] <unknown>\n\n[bad](javascript:test) " +
      "[[data:test|bad]] [[//example.org|no]] ![alt](https://example.net/x.png) &lt;script&gt;"
    await mount(doc, {filterCopy: true, readOnly: true})
    await page.evaluate(end => selectRanges([0,end]), doc.length)
    const data = await transfer("cut")
    assert.equal(await read(), doc)
    const copy = doc.replace("secret","public")
    assert.equal(data["text/plain"], copy)
    assert.equal(data["text/markdown"], copy)
    assert.match(data["text/html"], /<strong>public<\/strong>/)
    assert.doesNotMatch(data["text/html"], /secret|javascript:|href="(?:data:|\/\/)|<img|<script|<unknown>/)
    for (const marker of ["pickaxe-md markdown", "obsidian"]) {
      await mount("ab")
      await cursor(1)
      await transfer("paste", { "text/plain": copy, "text/html": data["text/html"].replace("pickaxe-md markdown", marker) })
      assert.equal(await read(), "a" + copy + "b")
      assert.equal(await head(), copy.length + 1)
      assert.ok(await run("undo"))
      assert.equal(await read(), "ab")
    }
    await mount("word")
    await page.evaluate(() => selectRanges([4,0]))
    await transfer("paste", {"text/plain":"plain", "text/markdown":"https://example.org"})
    assert.equal(await read(), "[word](https://example.org)")
    assert.equal(await head(), 0)
  })

  await t.test("rich cut has one undo and rich paste preserves line-wise and multi-cursor distribution", async () => {
    await mount("abc\ndef")
    await cursor(1)
    const line = await transfer("copy")
    assert.equal(line["text/plain"], "abc")
    await cursor(6)
    await transfer("paste", line)
    assert.equal(await read(), "abc\nabc\ndef")
    assert.equal(await head(), 10)
    assert.ok(await run("undo"))
    await page.evaluate(() => selectRanges([0,2],[6,4]))
    const cut = await transfer("cut")
    assert.equal(cut["text/markdown"], "ab\nde")
    assert.match(cut["text/html"], /<p>ab<br>\nde<\/p>/)
    assert.equal(await read(), "c\nf")
    assert.ok(await run("undo"))
    assert.equal(await read(), "abc\ndef")
    await page.evaluate(() => selectRanges([1],[5]))
    await transfer("paste", cut)
    assert.equal(await read(), "aabbc\nddeef")
    assert.deepEqual(await page.evaluate(() => disclosure()[0]), [[3,3],[9,9]])
  })

  await t.test("a cell copies its decoded text independently of table and document selection", async () => {
    const doc = "above\n\n| A | B |\n| --- | --- |\n| **bold**<br>one\\|two | other |\n\nbelow"
    await mount(doc)
    await get(".cm-lp-table td").first().click()
    await key.press("ControlOrMeta+a")
    const data = await transfer("copy")
    assert.equal(data["text/markdown"], "**bold**\none|two")
    assert.match(data["text/html"], /<p><strong>bold<\/strong><br>\none\|two<\/p>/)
    assert.equal(data["obsidian/table"], undefined)
    assert.equal(await read(), doc)
  })

  await t.test("paste preserves selected link direction, per-cursor URLs and the destination list prefix", async () => {
    const paste = (text, html = "") => page.evaluate(([text, html]) => {
      const transfer = new DataTransfer()
      transfer.setData("text/plain", text)
      if (html) transfer.setData("text/html", html)
      view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }))
      return view.state.selection.ranges.map(r => [r.anchor, r.head])
    }, [text, html])
    await mount("one two")
    await page.evaluate(() => selectRanges([3,0], [4,7]))
    assert.deepEqual(await paste("https://a.com\nhttps://b.com"), [[20,0], [21,41]])
    assert.equal(await read(), "[one](https://a.com) [two](https://b.com)")
    assert.ok(await run("undo"))
    assert.equal(await read(), "one two")
    for (const [prefix, plain, html, expected] of [
      ["- ", "- one\n- two", "", "- one\n- two"],
      ["2. [ ] ", "- [x] Done", "", "2. [x] Done"],
      ["- ", "x", "<ul><li>one</li><li>two</li></ul>", "- one\n- two"],
      ["", "x", "<ul><li><input type='checkbox' checked>Done</li></ul>", "- [x] Done"],
      ["", "x", "<ol start='3'><li>one<ul><li>X</li></ul></li></ol>", "3. one\n    - X"],
      ["", "x", "<mark>ok</mark>", "==ok=="],
      ["", "x", "<pre><code class='language-js'>a = b\n</code></pre>", "```js\na = b\n```"],
      ["", "x", "<table><tr><th>Name</th><th align='right'>Qty</th></tr><tr><td><b>a|b</b></td><td>3</td></tr></table>",
        "|Name|Qty|\n|---|--:|\n|**a\\|b**|3|"],
      ["", "x", "<table><tr><td>a</td><td>b</td></tr></table>", "|   |   |\n|---|---|\n|a|b|"],
    ]) {
      await mount(prefix)
      await cursor(prefix.length)
      await paste(plain, html)
      assert.equal(await read(), expected)
      assert.ok(await run("undo"))
      assert.equal(await read(), prefix)
    }
    await mount("label")
    await page.evaluate(() => selectRanges([0,5]))
    await paste("https://example.net", "<strong>rich</strong>")
    assert.equal(await read(), "**rich**")
    await mount("label")
    await page.evaluate(() => selectRanges([0,5]))
    await paste("javascript:alert(0)")
    assert.equal(await read(), "javascript:alert(0)")
  })

  await t.test("sanitized HTML, rich paste and drop, plain paste and read-only", async () => {
    const doc = "x\n\n<div onclick='bad()'><strong>Hello</strong><script>bad()</script><img src=x onerror='bad()'></div>"
    await mount(doc)
    assert.equal(await get(".cm-lp-html").textContent(), "Hello")
    assert.equal(await get(".cm-lp-html :is(script,img,[onclick])").count(), 0)
    await get(".cm-lp-html").click()
    await get(".cm-lp-html").waitFor({ state: "detached" })
    assert.equal(await head(), 3)
    assert.equal(await selected(), doc.slice(3))
    await mode("source")
    assert.equal(await read(), doc)
    const paste = (type, rich = true) => page.evaluate(([type, rich]) => {
      const transfer = new DataTransfer()
      transfer.setData("text/plain", "plain")
      if (rich) transfer.setData("text/html", typeof rich === "string" ? rich : "<strong>bold</strong><script>bad()</script>")
      const coords = view.coordsAtPos(0)
      const opts = { bubbles: true, cancelable: true, clipboardData: transfer, dataTransfer: transfer,
        clientX: coords.left, clientY: coords.top + 2 }
      view.contentDOM.dispatchEvent(type === "paste" ? new ClipboardEvent(type, opts) : new DragEvent(type, opts))
    }, [type, rich])
    for (const type of ["paste","drop"]) {
      await mount("")
      await paste(type)
      assert.equal(await read(), "**bold**", type)
    }
    await mount("")
    await paste("paste", '<p><strong>Bold</strong> <em>italics</em> <a href="https://example.org">Link</a></p><ul><li>one</li><li>two</li></ul>')
    assert.equal(await read(), "**Bold** _italics_ [Link](https://example.org)\n\n- one\n- two")
    await mount("")
    await paste("paste", false)
    assert.equal(await read(), "plain")
    await mount(example, {readOnly: true})
    await paste("paste")
    assert.equal(await read(), example)
    assert.equal(await get(".cm-lp-table select,.cm-lp-cell-editor,.cm-lp-swatch").count(), 0)
    assert.equal(await run("insertTable"), false)
  })
}
