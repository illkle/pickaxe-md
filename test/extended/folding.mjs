import { readFile } from "node:fs/promises"
import assert from "node:assert/strict"

export async function folding({ t, page, mount, read, selected, head, run, cursor, mode, key, get, example }) {
  await t.test("fold commands use the whole note before background parsing catches up", async () => {
    const doc = "# Intro\n" + "long paragraph\n\n".repeat(350) + "~~~\n# literal\n~~~\n\n" +
      "Second\n======\n\ntext\n\n## Sub\n\n- outer\n  - inner\n\n# Last\nend"
    const second = doc.indexOf("Second"), sub = doc.indexOf("## Sub"), last = doc.indexOf("# Last")
    const first = [7,second - 1]
    const all = [first,[second + 6,last - 1],[sub + 6,last - 1],
      [doc.indexOf("- outer") + 7,doc.indexOf("- inner") + 7],[last + 6,doc.length]]
    // Mount and invoke the command in one task, before the idle parser runs.
    for (const [command, pos, expected] of [
      ["toggleFold",0,[first]], ["toggleFold",sub,[all[2]]],
      ["foldMore",doc.indexOf("text"),[all[1]]], ["foldAll",0,all],
    ]) {
      const [initial, ranges, same] = await page.evaluate(([doc, command, pos]) => {
        mount(doc,{})
        const initial = parsed()
        selectRanges([pos])
        commands[command](view)
        return [initial,folded(),view.state.sliceDoc() === doc]
      }, [doc, command, pos])
      assert.ok(initial < second)
      assert.deepEqual(ranges, expected, command)
      assert.ok(same)
      await run("unfoldAll")
      assert.equal(await read(), doc)
    }
    const service = await page.evaluate(doc => {
      mount(doc,{})
      const {from,to} = foldable(view.state, 0, view.state.doc.line(1).to)
      return [from,to]
    }, doc)
    assert.deepEqual(service, first)
    await get(".cm-lp-fold").first().click()
    assert.deepEqual(await page.evaluate(() => folded()), [first])
    assert.equal(await read(), doc)
  })

  await t.test("visible fold arrows follow scrolling, adjacent headings and indentation across blank rows", async () => {
    const lines = ["# Empty","# Parent","text","","  child","","# Next","## Nested","body","",
      "- item","    - subitem","","Title","=====","last line",""]
    const doc = (lines.join("\n") + "\n").repeat(44)
    const result = await page.evaluate(async ([doc, count]) => {
      mount(doc,{})
      view.dom.style.height = "420px"
      const errors = []
      const expected = new Set([1,2,6,7,10,13])
      let checked = 0
      for (const style of ["live", "source"]) {
        mode(style)
        for (const i of [1,79,147,233,324,432,619,725,372,5]) {
          view.dispatch({selection:{anchor:view.state.doc.line(i).from},scrollIntoView:true})
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          for (const line of view.contentDOM.querySelectorAll(":scope > .cm-line")) {
            const row = view.state.doc.lineAt(view.posAtDOM(line))
            if (row.from >= parsed()) continue
            const button = line.querySelector(".cm-lp-fold")
            if (!!button !== expected.has((row.number-1) % count)) errors.push([style,row.number,row.text])
            checked++
          }
        }
      }
      return {errors,checked}
    }, [doc,lines.length])
    assert.deepEqual(result.errors, [])
    assert.ok(result.checked > 250)
    assert.equal(await read(), doc)
  })

  await t.test("folding nested lists and headings, including switching to Source", async () => {
    const doc = "# A\n\n- top\n    - child\n\n## B\n\ntext\n\n# C\n\nend"
    await mount(doc)
    await cursor(doc.indexOf("top"))
    assert.ok(await run("toggleFold"))
    assert.doesNotMatch(await get(".cm-content").innerText(), /child/)
    assert.ok(await run("unfoldAll"))
    assert.match(await get(".cm-content").innerText(), /child/)
    assert.ok(await run("foldAll"))
    assert.doesNotMatch(await get(".cm-content").innerText(), /text|child|end/)
    await mode("source")
    assert.doesNotMatch(await get(".cm-content").innerText(), /text|child|end/)
    assert.ok(await run("unfoldAll"))
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await read(), doc)
  })

  await t.test("Source keeps syntax, all characters and the original selection across modes", async () => {
    const doc = "# Title\n\n**bold** and _italics_ and ~~strike~~ and ==🟢green==\n`code` #tag #test/foo [site](https://example.org) [[Name|Link]]\n%%comment%%\n\n> quote\n\n---\n\n- item\n    - nested\n- [x] task\n\n```js\nconst a=1\n```\n\n![alt](img.png)\n\n| x | y |\n|---|---|\n| 1 | 2 |"
    await mount(doc)
    await page.evaluate(([a,b]) => selectRanges([a,b]), [doc.indexOf("%%"), doc.indexOf("bold")])
    await mode("source")
    assert.equal(await head(), doc.indexOf("bold"))
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await get(".cm-lp-h1").textContent(), "# Title")
    assert.equal(await get(".cm-lp-strong").textContent(), "**bold**")
    assert.equal(await get(".cm-lp-raw-url").first().textContent(), "https://example.org")
    assert.deepEqual(await get(".cm-lp-code").allTextContents(), ["`", "code", "`"])
    assert.equal(await get(".cm-lp-code-line").count(), 3)
    assert.equal(await get(".cm-lp-table-source").count(), 3)
    assert.equal(await get(".cm-lp-table, .cm-lp-image, .cm-lp-task, .cm-lp-bullet, .cm-lp-rule").count(), 0)
    const observed = await get(".cm-line").evaluateAll(rows => rows.map(row =>
      row.getBoundingClientRect().top - rows[0].getBoundingClientRect().top))
    const reference = [0,31,55,79,103,127,151,175,199,223,247,273,300,326,350,371,392,413,437,461,485,506,527]
    for (const [i, offset] of reference.entries()) assert.ok(Math.abs(observed[i] - offset) <= 3, "Source line " + i)
    await mode("live")
    assert.equal(await head(), doc.indexOf("bold"))
    assert.equal(await read(), doc)
    await mode("source")
    await cursor(doc.indexOf("- item") - 1)
    await key.press("ArrowDown")
    assert.equal(await head(), doc.indexOf("- item"))
    assert.equal(await run("undo"), false)
  })

  await t.test("Obsidian section boundaries, nested folds and caret steps", async () => {
    const doc = await readFile(new URL("../fixtures/Folding.md", import.meta.url), "utf8")
    await mount(doc)
    const row = text => get(".cm-line").filter({ hasText: text }).first()
    const arrow = text => row(text).locator(".cm-lp-fold")
    assert.equal(await get(".cm-gutters").count(), 0)
    assert.equal(await get(".cm-lp-fold").count(), 8)
    assert.equal(await arrow("Empty").count(), 0)
    assert.equal(await arrow("End").count(), 1)
    await arrow("End").click()
    assert.equal(await row("End").innerText(), "End…")
    await arrow("End").click()
    const firstLine = (await row("Start here").boundingBox()).y + 12
    for (const [label, expected] of [["Parent",68],["Child",161],["Sibling",383],["Subheading",434],["Next",527]]) {
      const rect = await row(label).locator(".cm-lp-heading").boundingBox()
      const delta = rect.y + rect.height / 2 - firstLine
      assert.ok(Math.abs(delta - expected) < 5, label + " offset " + delta)
    }
    assert.equal(await arrow("Child").evaluate(el => getComputedStyle(el).opacity), "0")
    await row("Child").hover()
    assert.equal(await arrow("Child").evaluate(el => getComputedStyle(el).opacity), "1")
    const first = await arrow("one").boundingBox()
    const second = await arrow("two").boundingBox()
    assert.ok(second.x - first.x > 32)
    await arrow("two").click()
    await arrow("one").click()
    await arrow("one").click()
    assert.equal(await arrow("two").getAttribute("aria-expanded"), "false")
    assert.equal(await head(), 0)
    await cursor(doc.indexOf("Child body") + 3)
    await arrow("Child").click()
    const end = doc.indexOf("## Sibling") - 1
    assert.equal(await head(), doc.indexOf("Child body") + 3)
    assert.equal(await page.evaluate(() => {
      const selection = getSelection()
      return view.posAtDOM(selection.anchorNode, selection.anchorOffset)
    }), end)
    assert.equal(await row("Child").innerText(), "Child…")
    assert.equal(await row("Child body").count(), 0)
    assert.ok((await row("Sibling").boundingBox()).y - (await row("Child").boundingBox()).y < 48)
    await key.press("ArrowLeft")
    assert.equal(await head(), doc.indexOf("Child body") - 1)
    assert.equal(await row("Child").innerText(), "## Child…")
    await key.press("ArrowRight")
    assert.equal(await head(), end)
    await key.press("ArrowRight")
    assert.equal(await head(), end + 1)
    await arrow("Parent").click()
    assert.equal(await row("Sibling").count(), 0)
    await row("Parent").locator(".cm-lp-ellipsis").click()
    assert.equal(await arrow("Child").getAttribute("aria-expanded"), "false")
    await row("Child").locator(".cm-lp-ellipsis").click()
    assert.equal(await arrow("two").getAttribute("aria-expanded"), "false")
    await mode("source")
    assert.equal(await arrow("two").getAttribute("aria-expanded"), "false")
    assert.ok(await get(".cm-lp-ellipsis").count() > 0)
    await arrow("Parent").click()
    await mode("live")
    assert.equal(await arrow("Parent").getAttribute("aria-expanded"), "false")
    await mode("source")
    assert.ok(await run("unfoldAll"))
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    assert.equal(await read(), doc)
  })

  await t.test("clicking a fold arrow preserves host focus and does not send typing into a hidden cell", async () => {
    const doc = "start\n\n# Outer\n\nintro\n\n## Inner\n\n| A long | Front |\n| ------ | ----- |\n| Bread  | Honey |\n\n# Last\n\noutro"
    const arrow = get(".cm-lp-fold").first()
    await mount(doc)
    await page.evaluate(() => {
      const field = document.createElement("input")
      field.id = "host-field"
      document.body.append(field)
      field.focus()
    })
    await arrow.click()
    await key.type("host")
    assert.equal(await get("#host-field").inputValue(), "host")
    assert.equal(await read(), doc)
    await arrow.click()
    await get("#host-field").evaluate(input => input.remove())
    await get("td").nth(1).click()
    await key.press("ControlOrMeta+a")
    assert.deepEqual(await page.evaluate(() => cellState()), ["Honey",0,5])
    await arrow.click()
    assert.equal(await get("table").count(), 0)
    await key.type("x")
    assert.equal(await read(), doc)
    assert.equal(await selected(), "Honey")
    await get(".cm-lp-ellipsis").click()
    await get(".cm-lp-cell-editor").waitFor()
    assert.deepEqual(await page.evaluate(() => cellState()), ["Honey",0,5])
    assert.equal(await read(), doc)
  })

  await t.test("Fold all collapses every level and a direct round trip restores the caret", async () => {
    const doc = await readFile(new URL("../fixtures/Folding.md", import.meta.url), "utf8")
    await mount(doc)
    const arrow = label => get(".cm-line").filter({ hasText: label }).first().locator(".cm-lp-fold")
    const pos = doc.indexOf("Child body") + 4
    await cursor(pos)
    await arrow("Child").click()
    await arrow("Child").click()
    assert.equal(await head(), pos)
    await cursor(0)
    await run("foldAll")
    assert.equal(await get(".cm-lp-ellipsis").count(), 3)
    for (const label of ["Parent", "Child", "one", "two"]) {
      assert.equal(await arrow(label).getAttribute("aria-expanded"), "false", label)
      await arrow(label).click()
    }
    await run("unfoldAll")
    assert.equal(await get(".cm-lp-ellipsis").count(), 0)
    assert.equal(await read(), doc)
  })

  await t.test("indentation folds follow columns and skip blank lines, independent of list syntax", async () => {
    const doc = "title\n\n  one\n   child\n  two\n\nend\n- item\nlazy\n\n[^a]: first\n    continuation\n\n# Heading\nbody"
    await mount(doc)
    const buttons = get(".cm-lp-fold")
    assert.equal(await buttons.count(), 4)
    assert.equal(await buttons.first().getAttribute("aria-label"), "Collapse section")
    await buttons.first().click()
    assert.deepEqual((await get(".cm-line").allTextContents()).slice(0, 3), ["title…", "", "end"])
    await mode("source")
    await get(".cm-lp-ellipsis").click()
    assert.deepEqual(await get(".cm-line").allTextContents(), doc.split("\n"))
    await mount(doc, { folding: { indentation: false } })
    assert.deepEqual(await buttons.evaluateAll(els => els.map(el => el.ariaLabel)), ["Collapse heading"])
    await mount(doc, { folding: { headings: false } })
    assert.equal(await buttons.count(), 3)
    await mount("1. item\n  1. nested\n  2. next\n2. last")
    assert.equal(await buttons.count(), 1)
    await buttons.click()
    assert.equal(await get(".cm-line").count(), 2)
  })

  await t.test("folding preserves reversed selections and moves through nested levels", async () => {
    const doc = "Before\n\n# Top\n\nFirst\n\n## Sub\n\nBody\n\n# Next\n\nLast"
    const pos = () => page.evaluate(() => {
      const { anchor, head } = view.state.selection.main
      return [anchor, head]
    })
    await mount(doc)
    const first = get(".cm-lp-fold").first()
    await page.evaluate(() => selectRanges([20, 14]))
    await first.click()
    assert.deepEqual(await pos(), [20, 14])
    await first.click()
    assert.deepEqual(await pos(), [20, 14])
    await first.click()
    await key.press("Shift+ArrowRight")
    assert.deepEqual(await pos(), [20, 35])
    await key.press("Shift+ArrowLeft")
    assert.deepEqual(await pos(), [20, 13])
    await run("unfoldAll")
    await cursor(doc.indexOf("Body"))
    assert.equal(await run("toggleFold"), false)
    for (const [command, label] of [["foldMore", "Sub…"], ["foldMore", "Top…"], ["foldLess", "Sub…"]]) {
      assert.ok(await run(command))
      assert.equal(await get(".cm-lp-folded").innerText(), label)
    }
    assert.ok(await run("foldLess"))
    assert.equal(await get(".cm-lp-folded").count(), 0)
    assert.equal(await head(), doc.indexOf("Body"))
    assert.equal(await read(), doc)
    await mount(doc, { folding: { revealBeforeDelete: false } })
    await cursor(doc.indexOf("First") - 2)
    await first.click()
    await key.press("Delete")
    assert.equal(await read(), "Before\n\n# Top\n# Next\n\nLast")
    assert.ok(await run("undo"))
    assert.equal(await read(), doc)
  })

  await t.test("editing a folded title and undo keep that section closed and reveal hidden ancestors", async () => {
    const doc = "Before\n\n# Top\n\nFirst\n\n## Sub\n\nBody\n\n# Next\n\nLast"
    const offsets = () => page.evaluate(() => folded().map(([from]) => from))
    for (const [pos, press, width] of [[10,"ControlOrMeta+b",4],[13,"x",1],[13,"Enter",1],[28,"Enter",1]]) {
      await mount(doc)
      await cursor(pos)
      await run("foldAll")
      const original = await offsets()
      assert.deepEqual(original,[13,28,42])
      await key.press(press)
      // Editing the nested heading reveals its parent, even after undo.
      const retained = pos === 28 ? [28,42] : original
      const next = retained.map(from => from >= pos ? from + width : from)
      assert.deepEqual(await offsets(),next)
      assert.ok(await run("undo"))
      assert.deepEqual(await offsets(),retained)
      assert.equal(await read(),doc)
      assert.ok(await run("redo"))
      assert.deepEqual(await offsets(),next)
    }
    await mount(doc)
    await cursor(16)
    await run("foldAll")
    await key.press("Shift+Tab")
    assert.deepEqual(await offsets(),[28,42])
    assert.equal(await read(),doc)
    await page.evaluate(() => selectRanges([10,36]))
    await run("foldAll")
    await key.press("ControlOrMeta+/")
    assert.deepEqual(await offsets(),[46])
    assert.equal(await read(),doc.slice(0,10) + "%%" + doc.slice(10,36) + "%%" + doc.slice(36))
    assert.ok(await run("undo"))
    assert.equal(await read(),doc)
    assert.deepEqual(await offsets(),[42])
  })

  await t.test("alternate delete shortcuts reveal hidden text and keep adjacent titles intact", async () => {
    const doc = "Start\n\n# Top\nbody\n\n# Next\nend"
    const start = doc.indexOf("\nbody"), end = doc.indexOf("\n# Next")
    const close = async (position, revealBeforeDelete = true) => {
      await mount(doc, { folding: { revealBeforeDelete } })
      await page.evaluate(range => selectRanges(range), position)
      await get(".cm-lp-fold").first().click()
      assert.deepEqual(await page.evaluate(() => folded()), [[start,end]])
    }
    const mac = process.platform === "darwin"
    for (const press of ["Shift+Backspace","Shift+Delete", ...mac ? [
      "Control+h","Control+Alt+h","Control+d","Control+k","Control+Backspace",
      "Alt+Shift+Backspace","Meta+Shift+Backspace",
    ] : []]) {
      await close([start + 2])
      await key.press(press)
      assert.equal(await read(), doc, press)
      assert.deepEqual(await page.evaluate(() => folded()), [], press)
    }
    await close([end,start])
    await key.press("Backspace")
    assert.equal(await read(), doc.slice(0,start) + doc.slice(end))
    assert.ok(await run("undo"))
    assert.equal(await read(), doc)
    if (!mac) return
    for (const position of [[start + 2],[end],[start,start + 2],[end - 1,start + 1]]) {
      await close(position, false)
      await key.press("Control+Backspace")
      assert.equal(await read(), doc.slice(0,start) + doc.slice(end))
      assert.equal(await head(), start)
      assert.ok(await run("undo"))
      assert.equal(await read(), doc)
    }
    await close([end], false)
    await key.press("Shift+Delete")
    assert.equal(await read(), doc)
    assert.equal(await head(), end)
    for (const position of [[end,end + 2],[end + 2,end]]) {
      await close(position, false)
      await key.press("Control+Backspace")
      assert.equal(await read(), doc.replace("# Next"," Next"))
      assert.equal(await head(), end + 1)
      assert.ok(await run("undo"))
      assert.equal(await read(), doc)
    }
  })

  await t.test("edits around a fold never silently delete hidden text", async () => {
    const doc = "Start\n\n# Parent\nbody\n\n## Child\ntext\n\n# Next\nend"
    const arrow = get(".cm-lp-fold").first()
    await mount(doc)
    await cursor(doc.indexOf("body"))
    await arrow.click()
    await key.press("Backspace")
    assert.equal(await read(), doc)
    assert.equal(await arrow.getAttribute("aria-expanded"), "true")
    await cursor(doc.indexOf("body") - 1)
    await arrow.click()
    await key.type("!")
    assert.equal(await read(), doc.replace("Parent", "Parent!"))
    assert.equal(await arrow.getAttribute("aria-expanded"), "false")
    await key.press("Delete")
    assert.equal(await arrow.getAttribute("aria-expanded"), "true")
    await run("undo")
    assert.equal(await read(), doc)
    await cursor(doc.indexOf("body") + 1)
    await arrow.click()
    await key.press("Enter")
    assert.equal(await read(), doc.replace("body", "b\nody"))
    assert.equal(await arrow.getAttribute("aria-expanded"), "true")
    await run("undo")
    assert.equal(await read(), doc)
    await cursor(doc.indexOf("# Parent"))
    await arrow.click()
    await key.press("Delete")
    // Editing a prefix can leave a mapped fold on an ordinary text line.
    await get(".cm-lp-ellipsis").click()
    assert.equal(await get(".cm-lp-ellipsis").count(), 0)
    assert.match(await get(".cm-content").innerText(), /body/)
  })
}
