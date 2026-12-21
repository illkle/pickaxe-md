import assert from "node:assert/strict"

export async function input({ t, page, mount, read, selected, head, run, cursor, mode, key, get, example, point }) {
  await t.test("full-width link brackets wait for IME commit and avoid rewriting stored text", async () => {
    const session = await page.context().newCDPSession(page)
    const compose = text => session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
    const commit = text => session.send("Input.insertText", { text })
    await mount("【【\n")
    await cursor(3)
    await compose("【【")
    await page.waitForTimeout(45)
    assert.equal(await read(), "【【\n【【")
    await compose("【【中")
    await commit("【【中")
    assert.equal(await read(), "【【\n【【中")
    await mount("")
    for (const [text, expected] of [["！【【", "![["], ["中文", "![[中文"], ["】】", "![[中文]]"]]) {
      await compose(text)
      await commit(text)
      await page.waitForFunction(value => view.state.sliceDoc() === value, expected)
      assert.equal(await head(), expected.length)
    }
    assert.ok(await run("undo"))
    assert.equal(await read(), "")
    await mount("", { expandBrackets: false })
    await key.insertText("【【")
    await page.waitForTimeout(50)
    assert.equal(await read(), "【【")
    await session.detach()
  })

  await t.test("column drags across different heading levels track the correct Markdown columns", async () => {
    const doc = "x\n\n# one here\n## middle level\n### last again\n\ny"
    for (const button of ["left", "middle"]) {
      await mount(doc)
      const point = (level, word, fraction) => get(".cm-lp-h" + level).evaluate((span, [word, fraction]) => {
        const range = document.createRange()
        range.setStart(span.firstChild, 0)
        range.setEnd(span.firstChild, word.length)
        const box = range.getBoundingClientRect()
        return [box.x + box.width * fraction, box.y + box.height / 2]
      }, [word, fraction])
      const a = await point(1, "one", .25), b = await point(3, "last", .87)
      if (button === "left") { await key.down("Shift"); await key.down("Alt") }
      await page.mouse.move(...a)
      await page.mouse.down({ button })
      try {
        assert.equal((await get(".cm-lp-h1").textContent()).startsWith("#"), button === "middle")
        await page.mouse.move(...b, {steps: 5})
      } finally {
        await page.mouse.up({ button })
        if (button === "left") { await key.up("Alt"); await key.up("Shift") }
      }
      await page.waitForFunction(() => document.querySelector(".cm-lp-h3")?.textContent.startsWith("###"))
      const ranges = await page.evaluate(() => view.state.selection.ranges.map(r => [r.anchor, r.head]))
      if (button === "left") {
        assert.deepEqual(ranges, [[0,0],[6,10],[17,21],[33,37]])
      } else {
        assert.equal(ranges.length, 3)
        assert.deepEqual(ranges.map(([a,b]) => [a - ranges[0][0], b - ranges[0][1]]), [[0,0],[11,11],[27,27]])
      }
      await key.press("Escape")
      assert.equal(await page.evaluate(() => view.state.selection.ranges.length), 1)
      assert.equal(await read(), doc)
    }
  })

  await t.test("native primary selection crosses blank lines, a callout, a fence and a live table", async () => {
    await mount(example)
    const from = example.indexOf("\n\n> [!info]"), table = example.indexOf("| Name")
    const to = example.indexOf("\n\n<div>")
    const grid = get(".cm-lp-table")
    for (const [a, b] of [[from, to], [to, from], [table, to], [0, example.length]]) {
      await page.evaluate(([a, b]) => selectRanges([a, b]), [a, b])
      assert.equal(await selected(), example.slice(Math.min(a,b), Math.max(a,b)))
      assert.equal(await grid.locator("table").count(), 1)
      assert.ok(await grid.evaluate(el => el.classList.contains("cm-lp-table-selected") &&
        getComputedStyle(el.querySelector("table"), "::after").backgroundColor !== "rgba(0, 0, 0, 0)"))
      assert.equal(await get(".cm-selectionBackground").count(), 0)
      if (Math.min(a, b) < table) {
        assert.match(await page.evaluate(() => getSelection().toString()), /> \[!info\]\n\n`{3}js\nconst answer = 42\n`{3}/)
        assert.notEqual(await get(".cm-lp-code-start").evaluate(el => getComputedStyle(el, "::selection").backgroundColor), "rgba(0, 0, 0, 0)")
      }
    }
    await page.evaluate(([a,b]) => selectRanges([a,b]), [from, table + 3])
    assert.equal(await grid.count(), 1)
    assert.equal(await get(".cm-lp-table-selected").count(), 0)
    await page.evaluate(() => selectRanges([0,5], [12,16], [25,25]))
    await get(".cm-lp-extra-ranges .cm-selectionBackground").waitFor()
    assert.equal(await get(".cm-cursor-secondary").count(), 2)
    await key.press("Escape")
    await cursor(0)
    await key.press("ControlOrMeta+a")
    assert.equal(await selected(), example)
    assert.equal(await get(".cm-lp-table-selected").count(), 1)
    await mode("source")
    assert.equal(await grid.count(), 0)
    await mode("live")
    assert.equal(await get(".cm-lp-table-selected").count(), 1)
    assert.equal(await read(), example)
  })

  await t.test("Enter, Tab, Shift-Tab, exit and task continuation", async () => {
    await mount("1. First\n2. Second")
    for (const [press, expected, pos] of [
      ["End", "1. First\n2. Second", 8],
      ["Enter", "1. First\n2. \n3. Second", 12],
      ["Tab", "1. First\n\t1. \n2. Second", 13],
      ["Shift+Tab", "1. First\n2. \n3. Second", 12],
      ["Enter", "1. First\n\n2. Second", 9],
    ]) {
      await key.press(press)
      assert.equal(await read(), expected, press)
      assert.equal(await head(), pos, press)
    }
    for (const item of ["- [x] done", "- [?] pending", "- [⚑] later"]) {
      await mount(item)
      await key.press("End")
      await key.press("Enter")
      assert.equal(await read(), item + "\n- [ ] ")
      await key.press("Enter")
      assert.equal(await read(), item + "\n")
    }
  })

  await t.test("smart editing keeps Markdown and the exact caret offset from each keystroke", async () => {
    // ¦ marks the caret in the document before and after the key.
    for (const [before, press, after] of [
      ["[¦](link)", "Enter", "[\n¦\n](link)"],
      ["a (¦) b", "Enter", "a (\n¦\n) b"],
      ["{¦}", "Enter", "{\n¦\n}"],
      ["(¦)", "Shift+Enter", "(\n¦)"],
      ["- [¦]", "Enter", "- [\n- ¦]"],
      ["- a¦ word", "Enter", "- a\n- ¦word"],
      ["- [ ] ¦todo", "Enter", "- [ ] \n- [ ] ¦todo"],
      ["1. [x] done¦", "Enter", "1. [x] done\n2. [ ] ¦"],
      ["> - [!] note¦", "Enter", "> - [!] note\n> - [ ] ¦"],
      ["> > ¦", "Enter", "> \n> ¦"],
      ["- text¦\n    + [x] sub", "Enter", "- text\n    + [ ] ¦\n    + [x] sub"],
      ["- text\n\t- ¦", "Enter", "- text\n- ¦"],
      ["\t¦- ", "Enter", "\n\t¦- "],
      ["- [ ]¦ task", "Enter", "- [ ]\n¦task"],
      ["1. one\n2. two¦\n3. three", "Shift+Enter", "1. one\n2. two\n   ¦\n3. three"],
      ["> - [ ] test¦ more", "Shift+Enter", "> - [ ] test\n>       ¦ more"],
      ["- [ ] ¦", "Backspace", "- [ ]¦"],
      ["1. ¦one", "Backspace", "1.¦one"],
      ["1. a¦\n2. b\n3. c", "Delete", "1. a¦2. b\n2. c"],
      ["¦1. a\n2. b\n3. c", "Delete", "¦. a\n1. b\n2. c"],
      ["    - item¦", "Home", "    - ¦item"],
      ["    - ¦item", "Home", "¦    - item"],
      ["abc¦ def", "Tab", "\tabc¦ def"],
      ["> quoted¦", "Tab", "> \tquoted¦"],
      ["   plain¦", "Shift+Tab", "plain¦"],
      ["- first¦", "Tab", "- first¦"],
      ["- first\n- second¦\n    - child", "Tab", "- first\n\t- second¦\n\t    - child"],
      ["1. a\n\t1. b¦\n2. c", "Shift+Tab", "1. a\n2. b¦\n3. c"],
      ["1. a\n2. b¦\n3. c\n\n# X\n\n9. d", "Tab", "1. a\n\t1. b¦\n2. c\n\n# X\n\n9. d"],
      ["```\n- a¦\n```", "Enter", "```\n- a\n  ¦\n```"],
      ["```\n1. a¦\n9. b\n```", "Enter", "```\n1. a\n   ¦\n9. b\n```"],
      ...(process.platform !== "darwin" ? [] : [
        ["1.¦ one\n2. two\n3. three", "Control+o", "1.¦\n one\n1. two\n2. three"],
        ["1.¦ one\n2. two\n3. three", "Control+t", "1 .¦one\n1. two\n2. three"],
        ["1. one¦\n3. two\n4. three", "Meta+Enter", "1. one\n¦\n2. two\n3. three"],
        ["¦previous\n***\nnext", "Control+n", "previous\n***\n¦next"],
        ["previous\n***\n¦next", "Control+p", "¦previous\n***\nnext"],
        ["¦previous\n> [!note]\n> Body\n\nnext", "Control+n", "previous\n> [!note]\n> Body\n¦\nnext"],
        ["abc\nd¦ef\nghi", "Alt+ArrowUp", "abc\n¦def\nghi"],
        ["abc\ndef¦\nghi", "Alt+ArrowDown", "abc\ndef\nghi¦"],
      ]),
    ]) {
      const doc = before.replace("¦", "")
      await mount(doc)
      await cursor(before.indexOf("¦"))
      await key.press(press)
      const actual = await read(), at = await head()
      assert.equal(actual.slice(0, at) + "¦" + actual.slice(at), after, before + " " + press)
      if (doc !== actual) {
        assert.ok(await run("undo"))
        assert.equal(await read(), doc, "undo " + press)
      }
    }
  })

  await t.test("soft list breaks keep the caret aligned before the first letter is typed", async () => {
    for (const source of [false, true]) {
      for (const [prefix, gap] of [["- a", 2],["1. a",3],["- [ ] a",6],["- a\n  - b",4]]) {
        await mount(prefix)
        if (source) await mode("source")
        await cursor(prefix.length)
        await key.press("Shift+Enter")
        assert.equal(await read(), prefix + "\n" + " ".repeat(gap))
        const caret = () => page.evaluate(() => {
          const pos = view.state.selection.main.head
          const row = view.contentDOM.lastElementChild
          return [view.coordsAtPos(pos).left, row.offsetHeight]
        })
        const before = await caret()
        assert.ok(before[1] > 24)
        await key.press("x")
        await key.press("ArrowLeft")
        // A complete four-space guide expands only once text follows it.
        const typed = await caret()
        assert.equal(typed[1], before[1])
        assert.equal(Math.round(typed[0] - before[0]), gap === 4 ? 19 : 0)
        await key.press("Delete")
        assert.deepEqual(await caret(), before)
      }
    }
  })

  await t.test("list edits distinguish carets, selected items and continuation lines", async () => {
    // Each result includes both endpoints for every cursor. Null means
    // the keystroke changed just the selection.
    for (const [doc, ranges, command, expected, offsets] of [
      ["- parent\n  continuation\n  next\n- end", [[31]], "Tab", "- parent\n  continuation\n  next\n\t- end", [[32,32]]],
      ["- A\n- B\n\t- C\n- D", [[6,7]], "Tab", "- A\n\t- B\n\t- C\n- D", [[7,8]]],
      ["- A\n- B\n\t- C\n- D", [[7]], "Tab", "- A\n\t- B\n\t\t- C\n- D", [[8,8]]],
      ["- A\n\t- B\n\t\t- C\n- D", [[1,8]], "Shift+Tab", "- A\n- B\n\t- C\n- D", [[1,7]]],
      ["1. a\n2. b\n3. c", [[6,14]], "Tab", "1. a\n\t1. b\n\t2. c", [[9,16]]],
      ["1. a\n2. b\n3. c", [[14,6]], "Tab", "1. a\n\t1. b\n\t2. c", [[16,9]]],
      ["1. a\n2. b\n3. c", [[6]], "Tab", "1. a\n\t1. b\n2. c", [[6,6]]],
      ["1. a\n    2. b\n    9. c\n2. end", [[4]], "Enter", "1. a\n    2. \n    3. b\n    4. c\n2. end", [[12,12]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[6,13]], "Enter", "- one\n\n\t\t\t- three\n- four", [[8,8]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[6],[29]], "Enter", "- one\n\n\t- two\n\t\t- three\n- four\n", [[8,8],[31,31]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[6],[29]], "Shift+Enter", "- one\n\n\t- two\n\t\t- three\n- four\n", [[7,7],[31,31]]],
      ["- a\n  > quote\n- b\n- c", [[20]], "Tab", "- a\n  > quote\n- b\n\t- c", [[21,21]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[6]], "Shift+ArrowUp", null, [[6,0]]],
      ["- list\n  first\n   - second\n  third\n- last", [[9]], "ArrowUp", null, [[2,2]]],
      ["- parent\n\tcontinuation\n\ttext\n- end", [[10]], "ArrowUp", null, [[0,0]]],
      ["1. [ ] one\n\t- [ ] two\n\t- [x] three\n2. [ ] four", [[0]], "Shift+ArrowDown", null, [[0,11]]],
      ["- one\n\t- two\n\t\t- three\n- four", [[0]], "Meta+d", "\t- two\n\t\t- three\n- four", [[0,0]]],
      ["- one\n  - two\n    - three\n- four", [[0],[6],[14],[26]], "Tab", "- one\n\t  - two\n\t    - three\n\t- four", [[0,0],[7,7],[15,15],[29,29]]],
    ]) {
      await mount(doc)
      await page.evaluate(ranges => selectRanges(...ranges), ranges)
      await key.press(command.replace("Meta+", "ControlOrMeta+"))
      assert.equal(await read(), expected ?? doc, command + " in " + doc)
      assert.deepEqual(await page.evaluate(() => view.state.selection.ranges.map(r => [r.anchor, r.head])),
        offsets, command + " in " + doc)
      if (expected !== null) {
        assert.ok(await run("undo"))
        assert.equal(await read(), doc)
      }
    }
  })
}
