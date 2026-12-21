import assert from "node:assert/strict"

export async function picker({ t, page, mount, read, run, cursor, key, get }) {
  await t.test("picker edits only the color prefix and undo restores it", async () => {
    await mount("==old==")
    await cursor(3)
    assert.equal(await get(".cm-lp-swatch").count(), 0)
    await mount("==🔴old== and ==🔵blue==")
    await cursor(5)
    await get(".cm-lp-swatch").click()
    assert.deepEqual(await get(".cm-lp-picker-menu button").allTextContents(),
      ["Default", "Red", "Orange", "Yellow", "Green", "Blue", "Purple"])
    await get(".cm-lp-picker-menu [data-action=green]").click()
    assert.equal(await read(), "==🟢old== and ==🔵blue==")
    await cursor((await read()).indexOf("blue"))
    await get(".cm-lp-swatch").focus()
    await key.press("Enter")
    assert.equal(await get(".cm-lp-picker-menu [aria-checked=true]").textContent(), "Blue")
    await key.press("Enter")
    assert.equal(await read(), "==🟢old== and ==blue==")
    await run("undo")
    assert.equal(await read(), "==🟢old== and ==🔵blue==")
  })

  await t.test("a cell keeps focus in a top-layer picker and a plain highlight accepts a double-click", async () => {
    const doc = "x\n\n| A | B |\n|---|---|\n| first | ==🟢hi== |\n\ny"
    await mount(doc)
    await get("td").first().click()
    await key.press("Tab")
    await key.press("ArrowRight")
    await get(".cm-lp-swatch").click()
    await get(".cm-lp-picker-menu [data-action=blue]").click()
    assert.equal(await read(), doc.replace("🟢","🔵"))
    assert.equal(await get(".cm-lp-cell-editor .cm-content:focus").count(),1)
    await run("undo")
    assert.equal(await read(),doc)
    await mount(doc.replace("🟢",""))
    const mark = get("td mark")
    const rect = await mark.boundingBox()
    await page.mouse.dblclick(rect.x + 1, rect.y + rect.height/2)
    assert.deepEqual(await page.evaluate(()=>window.getSelection().toString()),"==")
    assert.equal(await get(".cm-lp-picker-menu").count(),0)
  })

  await t.test("a pointer-opened highlight picker routes palette keys without stealing the cell caret", async () => {
    const doc = "x\n\n| Header | More |\n|---|---|\n| ==🟢green== | normal |\n\ny"
    const cell = () => page.evaluate(() => cellState())
    const palette = get(".cm-lp-picker-menu")
    for (const [action, expected] of [
      ["Escape", ["==🟢green==", 7, 7]],
      ["ArrowDown", ["==green==", 5, 5]],
      ["ArrowUp", ["==🟣green==", 7, 7]],
      ["mouse", ["==🔵green==", 7, 7]],
      ["g", ["==🟢gregen==", 8, 8]],
    ]) {
      await mount(doc)
      const r = await get("td mark").boundingBox()
      await page.mouse.dblclick(r.x + r.width / 2, r.y + r.height / 2)
      assert.equal(await palette.count(), 1)
      assert.deepEqual(await cell(), ["==🟢green==", 7, 7])
      if (action === "mouse") await palette.locator("[data-action=blue]").click()
      else {
        await key.press(action)
        if (action.startsWith("Arrow")) await key.press("Enter")
      }
      assert.equal(await get(".cm-lp-cell-editor .cm-content:focus").count(), 1)
      assert.deepEqual(await cell(), expected, action)
      if (action === "g") await key.press("Escape")
      assert.equal(await palette.count(), 0)
    }
  })
}
