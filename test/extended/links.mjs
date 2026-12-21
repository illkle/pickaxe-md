import assert from "node:assert/strict"

export async function links({ t, page, mount, read, selected, head, run, cursor, mode, key, get, example, modifier }) {
  await t.test("drag a rendered link without moving a previous selection or opening it", async () => {
    for (const [label, insert, opts] of [
      ["[site](https://example.org)", "https://example.org/", {}],
      ["<https://example.org>", "https://example.org/", {}],
      ["[[File|Alias]]", "File", {}],
      ["[relative](File.md)", "File.md", {}],
      ["[[File#Heading#^block|Alias]]", "[[File]]", { drop: true }],
      ["[[File|Alias]]", "", { readOnly: true }],
      ["[site](https://example.org)", "", { readOnly: true }],
    ]) {
      const doc = "above\n\n" + label + "\n\nbelow"
      await mount(doc, opts)
      await page.evaluate(() => selectRanges([1, 4]))
      const source = await get("[draggable=true][data-lp-target],[draggable=true][data-lp-url]").boundingBox()
      const target = await page.evaluate(() => view.coordsAtPos(view.state.doc.length - 3))
      await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
      await page.mouse.down()
      await page.mouse.move(target.left, (target.top + target.bottom) / 2, { steps: 6 })
      // Chrome may start the native drag on the last move. Give the
      // destination a dragover before releasing, as in the cell tests.
      await page.mouse.move(target.left, (target.top + target.bottom) / 2)
      await page.mouse.up()
      assert.equal(await read(), doc.slice(0, -3) + insert + "low", label)
      assert.deepEqual(await page.evaluate(() => events), opts.drop
        ? [[{path: "File", headings: ["Heading"], block: "block"}, true]] : [])
      if (opts.readOnly) continue
      assert.equal(await selected(), insert.startsWith("https") ? insert : "")
      assert.equal(await head(), doc.length - 3 + insert.length)
      await run("undo")
      assert.equal(await read(), doc)
    }
  })

  await t.test("dragging a rendered cell link copies its target into a cell or the note, in one undo", async () => {
    const dragLink = async (target, opts = {}) => {
      const link = get("td [draggable=true]").first()
      const box = await link.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(target.x, target.y, { steps: 10 })
      await page.mouse.move(target.x, target.y)
      if (opts.cancel) await key.press("Escape")
      await page.mouse.up()
    }
    for (const [label, insert, opts] of [
      ["[[Compare\\|Link]]", "Compare", {}],
      ["[[Folder/Note#Area\\|Link]]", "[[Folder/Note]]", { drop: true }],
      ["[Link](https://a.com)", "[Link](https://a.com/)", {}],
    ]) {
      const doc = "intro\n\n| Name | Qty | Ref |\n| :--- | ---: | :---: |\n| **B** | 2 | " + label + " |\n| A | 10 | |\n\nend"
      for (const [index, before, after] of [[0, "Na", "me"], [3, "**B", "**"], [4, "", "2"], [8, "", ""], [-1, "e", "nd"]]) {
        await mount(doc, opts)
        if (index >= 0) {
          const r = await get("th, td").nth(index).boundingBox()
          await dragLink({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
          const at = before.length + insert.length
          assert.deepEqual(await page.evaluate(() => cellState()), [before + insert + after, at, at])
          assert.equal(await get("td[aria-selected], th[aria-selected]").count(), 0)
          assert.ok((await read()).includes(label))
        } else {
          const r = await page.evaluate(() => view.coordsAtPos(view.state.doc.length - 2))
          await dragLink({ x: r.left, y: (r.top + r.bottom) / 2 })
          assert.equal(await read(), doc.slice(0, -2) + insert + after)
          assert.equal(await head(), doc.length - 2 + insert.length)
        }
        assert.deepEqual(await page.evaluate(() => events), opts.drop ? [[{path:"Folder/Note",headings:["Area"],block:undefined}, true]] : [])
        await run("undo")
        assert.equal(await read(), doc)
      }
      await mount(doc, opts)
      const r = await get("th").first().boundingBox()
      await dragLink({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, { cancel: true })
      assert.equal(await read(), doc)
      assert.deepEqual(await page.evaluate(() => events), [])
    }
  })

  await t.test("empty and repeated wiki aliases do not turn a caret into a text selection", async () => {
    for (const raw of ["[[Note|]]", "[[|]]", "[[Note||]]"]) {
      const doc = "x\n\n" + raw + "\n\ny"
      await mount(doc)
      await key.press("ArrowDown")
      await key.press("ArrowDown")
      assert.equal(await head(), 3 + raw.length)
      assert.equal(await selected(), "")
      assert.equal(await read(), doc)
    }
    await mount("x\n\n[[Title|a|b]] [[#]] [[Title|#name]] [[|alias]]")
    assert.deepEqual(await get(".cm-lp-internal").allTextContents(), ["ab", "#", "name", "alias"])
  })

  await t.test("internal targets, title chains, hover cancellation and completions", async () => {
    const doc = "Start\n\n# Parent\n\n## Child\n\nline ^x\n\n[[#Parent#Child|head]] [[#^x]] [alias](My%20Note.md#^id)"
    await mount(doc)
    const links = get(".cm-lp-internal")
    assert.deepEqual(await links.allTextContents(), ["head", "^x", "alias"])
    await links.last().click()
    assert.equal(await head(), 0)
    assert.deepEqual(await page.evaluate(() => events.splice(0)), [{ path: "My Note.md", headings: [], block: "id" }])
    await links.first().click(modifier)
    assert.equal(await head(), doc.indexOf("## Child"))
    await links.nth(1).click(modifier)
    assert.equal(await head(), doc.indexOf("^x"))
    await links.last().click(modifier)
    assert.deepEqual(await page.evaluate(() => events[0]), { path: "My Note.md", headings: [], block: "id" })
    await links.last().hover(modifier)
    await page.waitForFunction(() => document.querySelector(".cm-lp-preview")?.textContent.includes("My Note.md"))
    await page.mouse.move(1,1)
    await page.waitForFunction(() => events.includes("cancelled"))
    for (const format of ["wiki","markdown"]) {
      await mount("", { format })
      await key.type("[[My")
      await get(".cm-tooltip-autocomplete li").first().click()
      assert.equal(await read(), format === "wiki" ? "[[My Note#Title|Alias]]" : "[Alias](My%20Note#Title)")
    }
  })

  await t.test("hover previews support either modifier order, crossing the gap and switching modes", async () => {
    const doc = "Top\n\n[[Compare|hello]] and [label](Local.md)\n\nx [^id]\n\n[^id]: one\n    two"
    await mount(doc)
    const link = get('[data-lp-target="Compare"]')
    const card = get(".cm-lp-preview")
    await link.hover()
    await page.waitForTimeout(360)
    assert.equal(await card.count(), 0)
    await key.down("ControlOrMeta")
    await card.waitFor()
    await key.up("ControlOrMeta")
    assert.equal(await card.textContent(), "Preview of Compare")
    const box = await card.boundingBox(), label = await link.boundingBox()
    assert.ok(Math.abs(box.x - label.x) < 1)
    assert.ok(Math.abs(box.y - label.y - label.height - 10) < 1)
    await card.hover()
    await page.waitForTimeout(340)
    assert.equal(await card.count(), 1)
    await mode("source")
    await card.waitFor({ state: "detached" })
    await get('[data-lp-preview="Compare"]').first().hover(modifier)
    await card.waitFor()
    await page.mouse.move(1,1)
    await card.waitFor({ state: "detached" })
    await get('[data-lp-note="id"]').first().hover(modifier)
    await card.waitFor()
    assert.equal(await card.textContent(), "one\ntwo")
    await key.press("Escape")
    await card.waitFor({ state: "detached" })
    assert.equal(await read(), doc)
    assert.equal(await head(), 0)
  })

  await t.test("hover cancels stale providers and supports plain hover and host elements in static cells", async () => {
    await mount("x\n\n[[Slow]] and [[Ready]]", { slow: true, previewRequiresModifier: false })
    const card = get(".cm-lp-preview")
    await get('[data-lp-target="Slow"]').hover()
    await page.waitForFunction(() => events.includes("pending"))
    await get('[data-lp-target="Ready"]').hover()
    await page.waitForFunction(() => events.includes("cancelled"))
    await card.waitFor()
    await page.evaluate(() => resolveSlow("Old content"))
    assert.deepEqual(await card.allTextContents(), ["Preview of Ready"])
    await mount("top\n\n| A | B |\n| --- | --- |\n| [[Compare\\|cell]] | keep |", { element: true })
    await get(".cm-lp-table [data-lp-target]").hover(modifier)
    await card.waitFor()
    assert.equal(await card.locator("b").textContent(), "Compare")
    assert.equal(await get(".cm-lp-cell-editor").count(), 0)
    assert.equal(await head(), 0)
  })

  await t.test("Tab keeps a wiki target open and Enter commits a heading without an alias", async () => {
    await mount("")
    await key.type("[[co")
    const option = get(".cm-tooltip-autocomplete li").first()
    await option.waitFor()
    assert.equal(await get("li.cm-lp-choice").count(), 1)
    await key.press("Tab")
    assert.equal(await read(), "[[Compare]]")
    assert.equal(await head(), 9)
    await key.type("#")
    await get(".cm-completionDetail").waitFor()
    assert.equal(await get(".cm-completionLabel").innerText(), "Heading **bold**")
    await key.press("Enter")
    assert.equal(await read(), "[[Compare#Heading **bold**]]")
    assert.equal(await head(), (await read()).length)
  })

  await t.test("bare link prompts, trigger characters, aliases and navigation retain exact offsets", async () => {
    const option = get(".cm-lp-choice")
    const active = get(".cm-lp-choice[aria-selected=true]")
    await mount("")
    await key.type("[[")
    await option.first().waitFor()
    assert.equal(await active.count(), 0)
    await key.press("Enter")
    await key.press("Tab")
    assert.equal(await read(), "[[]]")
    assert.equal(await head(), 2)
    await key.type("m")
    await option.nth(1).waitFor()
    await option.nth(1).hover()
    assert.equal(await active.locator(".cm-completionLabel").innerText(), "More")
    await key.press("Tab")
    assert.equal(await read(), "[[Nested/More|More]]")
    assert.equal(await selected(), "More")
    await key.type("Alias")
    await active.waitFor()
    await key.press("Enter")
    assert.equal(await read(), "[[Nested/More|Alias]]")
    await mount("")
    await key.type("[[m")
    await active.waitFor()
    await key.press("Backspace")
    await get(".cm-lp-choice:not([aria-selected])").first().waitFor()
    await key.press("ArrowDown")
    await key.press("^")
    await get(".cm-lp-choice .cm-completionDetail").waitFor()
    assert.equal(await read(), "[[Compare^]]")
    await key.press("Enter")
    assert.equal(await read(), "[[Compare#^foo]]")
    assert.ok(await run("undo"))
    assert.equal(await read(), "[[Compare^]]")
    await mount("")
    await key.type("[[co")
    await active.waitFor()
    await key.press("#")
    await get(".cm-completionDetail").waitFor()
    await key.press("Enter")
    assert.equal(await read(), "[[Compare#Heading **bold**]]")
    await mount("")
    await key.type("[[co")
    await active.waitFor()
    await key.press("Shift+Enter")
    assert.equal(await read(), "[[co]]")
    assert.equal(await head(), 6)
    await mount("")
    await key.type("[[none")
    await active.getByText("No match found").waitFor()
    await key.press("Enter")
    assert.equal(await read(), "[[none]]")
    assert.equal(await head(), 8)
  })

  await t.test("completion edits only the active link and retains any existing alias", async () => {
    await mount("[[Old|label]] and [[Keep]]")
    await cursor(2)
    await key.type("c")
    await get(".cm-lp-choice").first().waitFor()
    await key.press("Enter")
    assert.equal(await read(), "[[Compare|label]] and [[Keep]]")
    assert.equal(await head(), 17)
    assert.ok(await run("undo"))
    assert.equal(await read(), "[[cOld|label]] and [[Keep]]")
    await mount("", { format: "markdown" })
    await key.type("[[co")
    await get(".cm-lp-choice").first().waitFor()
    await key.press("^")
    await get(".cm-completionDetail").waitFor()
    await key.press("Tab")
    assert.equal(await read(), "[](Compare#^foo)")
    assert.equal(await head(), 1)
  })

  await t.test("host tag suggestions continue a path with Tab and accept with a space", async () => {
    const active = get(".cm-lp-tag-choice[aria-selected=true]")
    await mount("", { tags: true })
    await key.type("#fol")
    await active.waitFor()
    await key.press("Tab")
    assert.equal(await read(), "#folder/")
    await active.waitFor()
    await key.press("Tab")
    assert.equal(await read(), "#folder/sub")
    await active.waitFor()
    await key.press("Enter")
    assert.equal(await read(), "#folder/sub ")
    await mount("", { tags: true })
    await key.type("#fo")
    await active.waitFor()
    await key.press("Control+n")
    await key.press("Enter")
    assert.equal(await read(), "#foobar ")
    assert.ok(await run("undo"))
    assert.equal(await read(), "")
  })
}
