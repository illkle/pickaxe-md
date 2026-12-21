import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"

const original = "Before\n\n| Name | Qty | Ref |\n| :--- | ---: | :---: |\n| **B** | 2 | [[Compare\\|Link]] |\n| A | 10 | |\n\nAfter {{unchanged}}"

test("Table interactions in Chrome", async t => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { EditorView } from "@codemirror/view"
      import { Compartment, EditorSelection, EditorState } from "@codemirror/state"
      import { core, setPreviewMode } from "pickaxe-md/core"
      import { createTables } from "pickaxe-md/tables"
      import { internalLinks } from "pickaxe-md/internal"
      import { htmlBlocks, richPaste } from "pickaxe-md/html"
      import { undo, redo } from "@codemirror/commands"
      window.mount = (doc, kind, parent = document.body) => {
        window.view?.destroy()
        window.events = []
        const options = kind === "aligned" || kind === "refuseAlign" ? {formatting:"obsidian"} : kind === "native" ? {contextMenu:false} : kind === "custom" ? {
          menuItems(items, ctx) {
            return [
              {id:"host", label:"<img> " + ctx.text, icon: doc => doc.createElement("i"),
                run: () => events.push([ctx.row,ctx.column,ctx.text])},
              {id:"other", label:"Unavailable", disabled:true},
              {...items[0],label:"Change row",children:items[0].children.filter(item => item.id === "addRowAbove")},
            ]
          },
        } : kind === "render" || kind === "renderSingle" ? {
          onContextMenu(event, ctx, items) {
            events.push([event.defaultPrevented, ctx.row, ctx.column, ctx.rowCount, ctx.columnCount,
              ctx.selection, ctx.text, items.map(item => item.id)])
            window.context = ctx
            window.anchor = [event.clientX,event.clientY]
            window.invoke = ctx.run
            // A host renderer may be async or return its own menu object.
            return Promise.resolve(items)
          },
        } : {}
        window.view = new EditorView({ parent, doc,
          extensions: [core({appearance:"dark", multipleCursors:kind !== "renderSingle", features:[createTables(options),
            internalLinks(kind === "links" ? {open:ref=>events.push(ref.path)} : {})],
            onOpenLink:kind === "links" ? url=>events.push(url) : undefined}), richPaste(),
            kind === "html" ? htmlBlocks(raw => !raw.includes("denied")) : [],
            kind === "aligned" ? EditorView.updateListener.of(update => {
              if (update.docChanged) update.changes.iterChangedRanges((from,to) => events.push([from,to]))
            }) : [],
            EditorState.readOnly.of(kind === "readOnly"), kind === "refuseAlign" ? EditorState.changeFilter.of(tr => !tr.docChanged) :
            kind === "filtered" ? EditorState.changeFilter.of(tr => !tr.newDoc.toString().includes("!")) : []] })
        view.focus()
      }
      window.dynamicGrid = doc => {
        window.view?.destroy()
        window.events = []
        const config = new Compartment()
        const table = createTables({ onContextMenu: (_event, ctx) => {
          window.context = ctx
          return events.push(ctx.kind)
        } })
        const preset = variant => core({ appearance:"dark", direction: variant === 1 ? "ltr" : "rtl",
          features: [variant < 3 ? table : createTables({contextMenu:false})],
          onOpenLink: variant === 1 ? undefined : url => events.push([variant,url]) })
        window.reconfigure = variant => view.dispatch({effects:config.reconfigure(preset(variant))})
        window.view = new EditorView({ parent: document.body, doc, extensions:config.of(preset(1)) })
        view.focus()
      }
      window.read = () => view.state.sliceDoc()
      window.parentSelection = () => view.state.selection.main
      window.select = (anchor, head=anchor) => {view.focus();view.dispatch({selection:{anchor,head}})}
      window.cursors = positions => view.dispatch({selection:EditorSelection.create(positions.map(n=>EditorSelection.cursor(n)))})
      window.mode = value => view.dispatch({effects:setPreviewMode.of(value)})
      window.undo = () => undo(view)
      window.redo = () => redo(view)
      window.cellLocked = () => !!EditorView.findFromDOM(document.querySelector(".cm-lp-cell-editor"))?.state.readOnly
      window.cell = () => {
        const node = view.dom.querySelector(".cm-lp-cell-editor")
        if (!node) return null
        const editor = EditorView.findFromDOM(node)
        const { anchor, head } = editor.state.selection.main
        const target = node.closest("td,th")
        return [target.parentElement.rowIndex,target.cellIndex,editor.state.sliceDoc(),anchor,head,editor.hasFocus]
      }
      window.clip = (type, data={}) => {
        const transfer = new DataTransfer()
        for (const [mime, value] of Object.entries(data)) transfer.setData(mime,value)
        const event = new ClipboardEvent(type,{bubbles:true,cancelable:true,clipboardData:transfer})
        document.activeElement.dispatchEvent(event)
        return Object.fromEntries(transfer.types.map(mime => [mime,transfer.getData(mime)]))
      }
    ` }, bundle: true, write: false,
  })
  const browser = await chromium.launch({ channel: "chrome", headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 720, height: 660 } })
  const errors = []
  page.on("pageerror", e => errors.push(e.stack))
  page.on("console", e => { if (e.type() === "error") errors.push(e.text()) })
  page.setDefaultTimeout(2000)
  await page.setContent("<!doctype html><body></body>")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const mount = (kind = "", doc = original) => page.evaluate(([doc, kind]) => mount(doc, kind), [doc, kind])
  const read = () => page.evaluate(() => read())
  const current = () => page.evaluate(() => cell())
  const select = (a,b) => page.evaluate(([a,b]) => select(a,b), [a,b])
  const press = async keys => { for (const key of keys.split(" ")) await page.keyboard.press(key) }
  const get = selector => page.locator(selector)
  const cell = (row, column) => get("tr").nth(row).locator("td, th").nth(column)
  const action = id => get('[data-action="' + id + '"]')
  const count = () => get("td[aria-selected=true], th[aria-selected=true]").count()
  const right = { button: "right" }
  const checkUndo = async (before = original) => {
    const changed = await read()
    assert.notEqual(changed, before)
    assert.ok(changed.endsWith("After {{unchanged}}"))
    assert.equal(await page.evaluate(() => undo()), true)
    assert.equal(await read(), before)
    assert.equal(await page.evaluate(() => redo()), true)
    assert.equal(await read(), changed)
  }
  const drag = async (from, to) => {
    async function point(loc) {
      const r = await loc.boundingBox()
      return [r.x + r.width / 2, r.y + r.height / 2]
    }
    await page.mouse.move(...await point(from))
    await page.mouse.down()
    await page.mouse.move(...await point(to), { steps: 8 })
    await page.mouse.up()
  }

  await t.test("text and rectangular drags keep the same endpoints in a closed shadow root", async () => {
    const doc = "intro\n\n| Alpha | Bravo | Gamma |\n| ----- | ----- | ----- |\n" +
      "| Delta | Echo  | Foxt  |\n| Green | Hotel | Indio |\n\nend"
    const gesture = async (shadow, from, to) => {
      const [a,b] = await page.evaluate(async ([doc,shadow,from,to]) => {
        document.querySelector("#table-host")?.remove()
        const host = document.body.appendChild(document.createElement("section"))
        host.id = "table-host"
        const root = shadow ? host.attachShadow({mode:"closed"}) : host
        mount(doc,"",root.appendChild(document.createElement("div")))
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return [from,to].map(([index,x]) => {
          const label = view.dom.querySelectorAll(".cm-lp-cell-text")[index]
          const range = document.createRange()
          range.selectNodeContents(label)
          const r = range.getBoundingClientRect()
          return [r.left + r.width*x, r.top + r.height/2]
        })
      },[doc,shadow,from,to])
      await page.mouse.move(...a)
      await page.mouse.down()
      // A press that survives a paint has its own native caret. Keep
      // both roots on that side of the drag threshold even under load.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await page.mouse.move(...b,{steps:5})
      await page.mouse.up()
      assert.equal(await read(),doc)
      return page.evaluate(() => [cell(),view.dom.querySelectorAll("[aria-selected=true]").length,
        parentSelection().anchor,parentSelection().head])
    }
    for (const [from,to,size,offset] of [
      [[0,.22],[0,.85],0], [[3,.85],[3,.22],0],
      [[0,.22],[1,.65],2], [[0,.85],[8,.3],9], [[8,.85],[2,.3],3],
      [[2,.15],[0,.71],3,1], [[6,.83],[8,.3],3,4],
      [[0,.83],[2,.3],3,4], [[5,.15],[3,.71],3,1],
    ]) {
      const expected = await gesture(false,from,to)
      assert.ok(expected[0])
      assert.equal(expected[1],size)
      if (offset != null) assert.deepEqual(expected[0].slice(3,5),[offset,offset])
      if (!size) assert.notEqual(expected[0][3],expected[0][4])
      assert.deepEqual(await gesture(true,from,to),expected)
    }
    await page.evaluate(() => document.querySelector("#table-host").remove())
  })

  await t.test("inactive cells render decoded labels without changing Markdown or fetching embedded resources", async () => {
    const rows = [
      ["[[Folder/Note#Area#Child]]", "Folder/Note > Area > Child"], ["[[#^key]]", "^key"], ["[[Note\\|0]]", "0"],
      ["unclosed **text", "unclosed **text"], ["a %%comment%% b", "a  b"], ["a %%open", "a %%open"],
      ["[id][unknown]", "[id][unknown]"], ["[local](note.md \"title\")", "local"], ["a ^block-id", "a "],
      ["[^id] ^[note] ^[more]", "id [1] [2]"], ["&amp; &lt;b&gt; &#x1f342;", "& <b> 🍂"],
      ["`a\\|b`", "a\\|b"], ["<b>**strong**</b>", "strong"], ["<span onclick='alert(1)'>hi</span>", "hi"],
      ["<u>denied</u>", "<u>denied</u>"], ["<img src=absent>", "<img src=absent>"],
    ]
    const doc = "Start\n\n| A | B |\n|---|---|\n" + rows.map(([raw]) => "| " + raw + " | one |").join("\n") + "\n\nEnd"
    await mount("html",doc)
    assert.deepEqual(await get("td:first-child .cm-lp-cell-text").allTextContents(), rows.map(([,text]) => text))
    assert.equal(await get("td [onclick], td img, td script").count(), 0)
    assert.equal(await get("td b b").count(), 1)
    await page.evaluate(() => mode("source"))
    assert.equal(await get("table").count(), 0)
    assert.equal(await read(), doc)
    await mount("",doc)
    assert.equal(await cell(13,0).textContent(), "<b>strong</b>")
  })

  await t.test("passive Markdown closes the first matching style and preserves every delimiter on entry", async () => {
    const samples = [
      ["**a **b** c**","a b c","b",["a "," c"]],
      ["***text***","text","b i",["text"]],
      ["_a_b_","a_b","i",["a_b"]],
      ["*a**b*","a**b","i",["a**b"]],
      ["*a\\**","*a**","i",[]],
      ["*a **b** c*","a b c","i b",["b"]],
      ["==a ==b==","a ==b","mark",["a ==b"]],
      ["~~a ~~b~~ c~~","a ~~b c~~","s",["a ~~b"]],
      ["a ** b**","a  b","b",[" b"]],
    ]
    const doc = "top\n\n| A | B |\n|---|---|\n" + samples.map(([text]) => "| " + text + " | z |").join("\n") + "\n\nend"
    await mount("", doc)
    for (const [i,[raw,text,selector,parts]] of samples.entries()) {
      const row = cell(i+1,0).locator(".cm-lp-cell-text")
      assert.equal(await row.textContent(),text,raw)
      assert.deepEqual(await row.locator(selector).allTextContents(),parts,raw)
      await row.click()
      assert.equal((await current())[2],raw)
      await press("Tab")
    }
    await page.evaluate(() => mode("source"))
    assert.equal(await read(),doc)
  })

  await t.test("inline note numbers span a table, survive Tab and restart in a separate grid or clipboard", async () => {
    const doc = "top ^[outside]\n\n| ^[a] | ^[b] |\n|---|---|\n| x ^[c] | y ^[d] ^[e] |\n\n" +
      "More\n\n| A | B |\n|---|---|\n| ^[new] | [^unresolved] |\n\nend"
    await mount("",doc)
    const notes = () => get(".cm-lp-cell-note").allTextContents()
    assert.deepEqual(await notes(),["[1]","[2]","[3]","[4]","[5]","[1]"])
    await cell(0,0).click()
    await press("Tab Tab")
    assert.equal((await current())[2],"x ^[c]")
    assert.deepEqual(await notes(),["[1]","[2]","[4]","[5]","[1]"])
    await select(0)
    await page.waitForFunction(() => !cell())
    assert.deepEqual(await notes(),["[1]","[2]","[3]","[4]","[5]","[1]"])
    await drag(cell(1,0),cell(1,1))
    const copied = await page.evaluate(() => clip("copy"))
    assert.deepEqual(copied["text/html"].match(/\[\d+\]/g),["[1]","[2]","[3]"])
    assert.deepEqual(JSON.parse(copied["obsidian/table"]).rows,[["x ^[c]","y ^[d] ^[e]"]])
    assert.equal(await read(),doc)
  })

  await t.test("a bracket in a link, code or escape does not end a rendered inline note", async () => {
    const values = ["^[a [link](https://a) b]", "^[a `]` b]", "^[x \\] y]", "^[]", "^[a [x] end"]
    const doc = "top\n\n| A | B |\n|---|---|\n" + values.map(value => "| " + value + " | z |").join("\n") + "\n\nend"
    await mount("", doc)
    assert.deepEqual(await get("td:first-child .cm-lp-cell-text").allTextContents(),
      ["[1]","[2]","[3]","[4]","^[a [x] end"])
    await cell(1,0).click()
    assert.equal((await current())[2], values[0])
    await press("Tab")
    assert.equal(await cell(1,0).textContent(),"[1]")
    assert.equal(await read(), doc)
  })

  await t.test("passive code finds matching backticks, keeps literal breaks and trims display padding only", async () => {
    const samples = [
      ["``<br>`","`<br>","<br>",0],
      ["``a`<br>b`","`ab`","a",1],
      ["a ```foo`` b","a `foo b","foo",0],
      ["`` `code` ``","`code`","`code`",0],
      ["`  x  `"," x "," x ",0],
      ["`   `","   ","   ",0],
      ["` a\\|b `","a\\|b","a\\|b",0],
      ["<code>abc</code>","abc","abc",0],
    ]
    const doc = "top\n\n| A | B |\n|---|---|\n" + samples.map(([text]) => "| " + text + " | z |").join("\n") + "\n\nend"
    await mount("html",doc)
    for (const [i,[raw,text,code,lines]] of samples.entries()) {
      const row = cell(i+1,0).locator(".cm-lp-cell-text")
      assert.equal(await row.textContent(),text,raw)
      assert.equal(await row.locator("code.cm-lp-code").textContent(),code,raw)
      assert.equal(await row.locator("br").count(),lines,raw)
    }
    await cell(1,0).click()
    assert.equal((await current())[2],samples[0][0])
    await page.evaluate(() => mode("source"))
    assert.equal(await read(),doc)
  })

  await t.test("the first hit in a formatted cell measures the label before revealing source", async () => {
    for (const [markup,selector,expected] of [
      ["<em>hello</em> world","em",14],
      ["**strong**","b",5],
      ["one<br>**bold**","b",8],
      ["a &amp; tail",".cm-lp-cell-text",2],
    ]) {
      const doc = "x\n\n| Header | More |\n|---|---|\n| "+markup+" | normal |\n\ny"
      await mount("html",doc)
      await cell(1,0).locator(selector).click()
      const value = markup.replace("<br>", "\n")
      assert.deepEqual(await current(), [1,0,value,expected,expected,true], markup)
      await page.evaluate(() => mode("source"))
      assert.equal(await read(),doc)
    }
  })

  await t.test("a click beside a wrapped, draggable link measures the visible second line", async () => {
    const doc = "x\n\n| H | K |\n|---|---|\n| a[b<br>c](d) | w |\n\ny"
    await mount("links",doc)
    const target = cell(1,0)
    assert.equal(await target.locator("[draggable=true]").count(),1)
    await target.click()
    assert.deepEqual(await current(), [1,0,"a[b\nc](d)",5,5,true])
    assert.equal(await read(),doc)
  })

  await t.test("a context click after hidden breaks targets the exact link in decoded text", async () => {
    const doc = "x\n\n| Header | More |\n|---|---|\n| %%hide<br>me%% [[Note\\|Alias]] | normal |\n\ny"
    await mount("render",doc)
    await cell(1,0).locator(".cm-lp-internal").click(right)
    assert.deepEqual(await page.evaluate(() => context.target), { kind:"internal",value:"Note",from:14,to:24 })
    await page.evaluate(() => invoke("editLink"))
    assert.deepEqual((await current()).slice(3),[14,24,true])
    assert.equal(await read(),doc)
  })

  await t.test("literal break tags and escaped pipes keep host menu coordinates after Tab and Source", async () => {
    const raw = "`x<br>`<br/>hi<BR>[[Note\\|Alias]]"
    const decoded = "`x<br>`<br/>hi\n[[Note|Alias]]"
    const doc = "x\n\n| Header | More |\n|---|---|\n| " + raw + " | normal |\n\ny"
    await mount("render", doc)
    const link = cell(1,0).locator(".cm-lp-internal")
    await link.click(right)
    const from = decoded.indexOf("Note"), to = decoded.indexOf("]]")
    assert.deepEqual(await page.evaluate(() => context.target), { kind:"internal",value:"Note",from,to })
    await page.evaluate(() => invoke("editLink"))
    assert.deepEqual(await current(), [1,0,decoded,from,to,true])
    await press("Tab Shift+Tab")
    assert.deepEqual(await current(), [1,0,decoded,0,decoded.length,true])
    await page.evaluate(() => mode("source"))
    assert.equal(await read(), doc)
    await select(doc.indexOf("Note"))
    await page.evaluate(() => mode("live"))
    assert.deepEqual(await current(), [1,0,decoded,from,from,true])
  })

  await t.test("rendered links and active links or tags keep their table actions", async () => {
    const samples = [
      ["[[Note\\|Label]]", ".cm-lp-internal", "Note", [2,12]],
      ["[Site](https://site.test/a)", ".cm-lp-link", "https://site.test/a", [7,26]],
      ["label #tag/sub", ".cm-lp-tag", null, [7,14]],
    ]
    for (const [value, selector, target, offsets] of samples) {
      const doc = "x\n\n| A | B |\n|---|---|\n| first | " + value + " |\n\ny"
      await mount("links", doc)
      const node = cell(1,1)
      await node.locator(selector).click(right)
      assert.equal(await action("row").count(), 1)
      assert.equal(await action("editLink").count(), 0)
      assert.equal(await action("copyUrl").count(), Number(value.startsWith("[Site")))
      if (target) {
        await action("openLink").click()
        assert.deepEqual(await page.evaluate(() => events), [target])
      } else await press("Escape")
      assert.equal(await current(), null)
      await cell(1,0).click()
      await press("Tab ArrowRight")
      await node.locator(selector).first().click(right)
      assert.equal(await action("column").count(), 1)
      assert.equal(await action("format").count(), 0)
      await action(target ? "editLink" : "editTag").click()
      assert.deepEqual(await current(), [1,1,value.replace("\\|","|"), ...offsets,true])
      assert.equal(await read(), doc)
    }
  })

  await t.test("a host menu receives link offsets in decoded cell text and can edit the destination later", async () => {
    const doc = original.replace("[[Compare\\|Link]]", "first<br>[[Compare\\|Link]]")
    await mount("render", doc)
    await cell(1,2).locator(".cm-lp-internal").click(right)
    assert.deepEqual(await page.evaluate(() => context.target), {kind:"internal",value:"Compare",from:8,to:20})
    await page.evaluate(() => invoke("editLink"))
    assert.deepEqual(await current(), [1,2,"first\n[[Compare|Link]]",8,20,true])
    await page.keyboard.type("Other")
    assert.equal(await read(), doc.replace("Compare\\|Link", "Other"))
    await page.evaluate(() => invoke("editLink"))
    assert.deepEqual((await current()).slice(3,5), [13,13])
    assert.equal(await page.evaluate(() => undo()), true)
    assert.equal(await read(), doc)
  })

  await t.test("row, column and sort menus target the clicked cell and share one history", async () => {
    for (const [group, id, row, col, check] of [
      ["row", "duplicateRow",1,1, text => text.match(/\*\*B\*\*/g).length === 2],
      ["row", "addRowAbove",0,0, text => text.includes("|  |  |  |\n| :--- |")],
      ["column", "duplicateColumn",1,2, text => text.includes("Ref | Ref |")],
      ["column", "addColumnBefore",1,1, text => text.includes("Name |  | Qty")],
      ["column", "alignCenter",1,1, text => text.includes(":--- | :---: |")],
      [null, "ascending",1,0, text => text.indexOf("| A |") < text.indexOf("**B**")],
    ]) {
      await mount()
      await cell(row,col).click(right)
      assert.equal(await get('[role="menu"]').count(), 1)
      if (group) await action(group).hover()
      await action(id).click()
      assert.equal(await get('[role="menu"]').count(), 0)
      assert.ok(check(await read()), id)
      await checkUndo()
    }
  })

  await t.test("table menu commands set the caret without selecting the destination value", async () => {
    for (const [group, id, expected] of [
      ["row", "duplicateRow", [2,0,"**B**"]],
      ["row", "down", [2,0,"**B**"]],
      ["column", "duplicateColumn", [1,1,"**B**"]],
      ["column", "right", [1,1,"**B**"]],
      [null, "ascending", [1,0,"A"]],
    ]) {
      await mount()
      await cell(1,0).click(right)
      if (group) await action(group).hover()
      await action(id).click()
      assert.deepEqual(await current(), [...expected,0,0,true], id)
      await checkUndo()
    }
    await mount()
    await select(2)
    await cell(1,1).click(right)
    await action("column").hover()
    await action("alignLeft").click()
    assert.equal(await current(), null)
    assert.equal(await page.evaluate(() => parentSelection().head), 2)
    await checkUndo()
  })

  await t.test("dragging visible Markdown and transforming a rectangle retain text endpoints", async () => {
    await mount()
    const a = await cell(1,0).boundingBox(), b = await cell(1,1).boundingBox()
    await page.mouse.move(a.x+10, a.y+10)
    await page.mouse.down()
    await page.mouse.move(b.x+10, b.y+10, {steps: 10})
    await page.mouse.up()
    assert.equal(await count(), 2)
    assert.deepEqual(await current(), [1,0,"**B**",2,3,true])
    await cell(1,1).click(right)
    await action("format").hover()
    await action("clearFormatting").click()
    assert.equal(await count(), 2)
    assert.equal(await read(), original.replace("**B**", "B"))
    await checkUndo()
    await mount()
    await drag(cell(1,1), cell(2,2))
    await cell(2,1).click(right)
    await action("alignCenter").click()
    assert.equal(await count(), 4)
    assert.equal(await current(), null)
    await cell(2,2).click(right)
    await action("clear").click()
    assert.equal(await count(), 4)
    assert.deepEqual(await current(), [1,1,"",0,0,true])
    assert.equal(await get("tr").count(), 3)
    assert.ok((await read()).includes("**B**"))
  })

  await t.test("cut and delete place the caret beside removed rows and columns", async () => {
    for (const [i,j,k,l,key,expected] of [
      [1,0,1,2,"Backspace",[0,2,"Ref"]],
      [1,0,1,2,"Delete",[1,2,""]],
      [0,1,2,1,"Backspace",[2,0,"A"]],
      [0,1,2,1,"Delete",[2,1,""]],
      [1,2,1,0,"Backspace",[0,0,"Name"]],
      [1,2,1,0,"Delete",[1,0,"A"]],
      [2,1,0,1,"Backspace",[0,0,"Name"]],
      [2,1,0,1,"Delete",[0,1,"Ref"]],
    ]) {
      await mount()
      await drag(cell(i,j),cell(k,l))
      await press(key)
      assert.deepEqual(await current(), [...expected,0,0,true])
      await checkUndo()
    }
    for (const row of [0,2]) {
      await mount()
      await drag(cell(row,0),cell(row,2))
      await page.evaluate(() => clip("cut"))
      assert.equal(await current(), null)
      const doc = await read()
      const empty = row === 0 ? doc.indexOf("|") - 1 : doc.lastIndexOf("|") + 2
      assert.equal(await page.evaluate(() => parentSelection().head), empty)
      assert.equal(doc.slice(empty - 1, empty + 1), "\n\n")
      await checkUndo()
    }
  })

  await t.test("a pointer menu keeps input in the active cell or on the table that opened it", async () => {
    await mount()
    await cell(1,1).click(right)
    await press("Escape x")
    assert.equal(await current(), null)
    assert.equal(await read(), original)
    await cell(0,0).click()
    await press("End Shift+Home")
    await cell(0,0).locator(".cm-line").click(right)
    assert.deepEqual(await current(), [0,0,"Name",4,0,true])
    await press("ArrowDown ArrowDown ArrowDown ArrowRight")
    assert.equal(await action("bold").getAttribute("data-current"), "")
    await press("x")
    assert.equal(await read(), original.replace("Name","x"))
    assert.equal(await get('[role="menu"]').count(), 0)
    await checkUndo()
    await mount()
    await cell(1,1).click()
    await press("Home")
    await cell(2,2).click(right)
    await press("Escape a Backspace")
    assert.equal(await read(), original)
    await press("Tab")
    assert.deepEqual(await current(), [1,1,"2",0,0,true])
  })

  await t.test("keyboard submenus, Escape restores the cell editor, outside press and teardown", async () => {
    await mount()
    await cell(1,1).click()
    await press("Shift+F10")
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), "link")
    await press("End ArrowUp ArrowUp ArrowUp ArrowRight")
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), "addRowAbove")
    await press("End")
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), "removeRow")
    await press("ArrowLeft ArrowDown ArrowRight")
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), "addColumnBefore")
    await press("Escape Escape")
    assert.equal((await current()).at(-1), true)
    await get(".cm-lp-cell-editor").click(right)
    await get(".cm-line").first().click()
    assert.equal(await get('[role="menu"]').count(), 0)
    await cell(0,0).click(right)
    await page.evaluate(() => mode("source"))
    assert.equal(await get('[role="menu"]').count(), 0)
    assert.equal(await read(), original)
  })

  await t.test("the host can relabel, filter, extend or completely replace the menu", async () => {
    await mount("custom")
    await cell(1,2).click(right)
    assert.equal(await action("host").innerText(), "<img> [[Compare\\|Link]]")
    assert.equal(await get(".cm-lp-table-menu img").count(), 0)
    assert.equal(await action("host").locator("i").getAttribute("aria-hidden"), "true")
    assert.equal(await action("row").locator("svg").count(), 1)
    assert.equal(await action("other").isDisabled(), true)
    assert.equal(await action("row").innerText(), "Change row")
    await action("row").hover()
    assert.equal(await action("removeRow").count(), 0)
    await action("host").click()
    assert.deepEqual(await page.evaluate(() => events), [[1,2,"[[Compare\\|Link]]"]])
    assert.equal(await read(), original)
    await mount("render")
    await cell(1,1).click(right)
    assert.equal(await get('[role="menu"]').count(), 0)
    assert.deepEqual(await page.evaluate(() => events), [[true,1,1,3,3,null,"2",["row","column","ascending","descending"]]])
    await page.evaluate(() => invoke("duplicateRow"))
    assert.equal(await get("tr").count(), 4)
    await page.evaluate(() => invoke("removeRow"))
    assert.equal(await get("tr").count(), 4)
    await mount("render")
    await drag(cell(1,0),cell(2,1))
    await cell(1,1).click(right)
    assert.deepEqual(await page.evaluate(() => events[0][5]), { top:1, bottom:2, left:0, right:1 })
    await page.evaluate(() => {mode("source");invoke("delete")})
    assert.equal(await read(), original)
    for (const kind of ["native","readOnly"]) {
      await mount(kind)
      const allowed = await cell(1,0).evaluate(el => el.dispatchEvent(new MouseEvent("contextmenu", {bubbles:true,cancelable:true})))
      assert.equal(allowed, true)
      assert.equal(await get('[role="menu"]').count(), 0)
    }
  })

  await t.test("a host menu can position a Shift+F10 invocation below the active cell", async () => {
    await mount("render")
    await cell(2,1).click()
    await press("Shift+F10")
    const [trigger,dx,dy] = await page.evaluate(() => {
      const rect = context.cell.getBoundingClientRect()
      return [context.trigger, anchor[0]-rect.left, anchor[1]-rect.bottom]
    })
    assert.equal(trigger, "keyboard")
    assert.ok(Math.abs(dx)<1 && Math.abs(dy)<1)
    assert.equal(await read(), original)
  })

  await t.test("reconfiguring the host preserves the active selection and refreshes link and menu callbacks", async () => {
    const doc = original.replace("[[Compare\\|Link]]", "[link](https://a.org)")
    await page.evaluate(text => dynamicGrid(text), doc)
    const target = cell(1,2).locator("[data-lp-url]")
    assert.equal(await target.getAttribute("draggable"), null)
    await cell(2,1).click()
    await press("End Shift+ArrowLeft Shift+F10")
    assert.deepEqual(await current(), [2,1,"10",2,1,true])
    assert.deepEqual(await page.evaluate(() => events), ["text"])
    await page.evaluate(() => reconfigure(2))
    assert.deepEqual(await current(), [2,1,"10",2,1,true])
    assert.equal(await cell(1,0).getAttribute("dir"), "rtl")
    assert.equal(await target.getAttribute("draggable"), "true")
    await page.evaluate(() => context.run("removeRow"))
    assert.equal(await read(), doc)
    await target.click()
    assert.deepEqual(await page.evaluate(() => events), ["text", [2,"https://a.org"]])
    await drag(cell(1,0), cell(2,1))
    assert.equal(await count(), 4)
    await page.evaluate(() => reconfigure(3))
    assert.equal(await count(), 4)
    const forwarded = await get(".cm-lp-row-handle").first().evaluate(el => {
      let seen = false
      const observe = () => { seen = true }
      document.addEventListener("contextmenu", observe)
      const allowed = el.dispatchEvent(new MouseEvent("contextmenu", { bubbles:true, cancelable:true }))
      document.removeEventListener("contextmenu", observe)
      return seen && allowed
    })
    assert.equal(forwarded, true)
    assert.equal(await read(), doc)
  })

  await t.test("a host menu can transform selected cells atomically after moving focus", async () => {
    await mount("render")
    await drag(cell(1,1),cell(2,2))
    await cell(1,1).click(right)
    const result = await page.evaluate(() => {
      const button = document.body.appendChild(document.createElement("button"))
      button.focus()
      return new Promise(resolve => queueMicrotask(() => {
        const input = []
        context.updateCells((text, row, column) => {
          input.push([row,column,text])
          if (column === 1) return text + " | " + row + "\nunits"
        })
        context.updateCells(() => "stale")
        button.remove()
        resolve([context.trigger, input])
      }))
    })
    assert.deepEqual(result, ["pointer", [[1,1,"2"],[1,2,"[[Compare|Link]]"],[2,1,"10"],[2,2,""]]])
    assert.equal(await read(), original.replace(" 2 ", " 2 \\| 1<br>units ").replace(" 10 ", " 10 \\| 2<br>units "))
    assert.equal(await count(), 4)
    await checkUndo()
  })

  await t.test("the format menu follows the top-left cell of a reversed rectangle and the active word", async () => {
    await mount()
    await drag(cell(2,1),cell(1,0))
    assert.equal(await count(),4)
    await cell(2,1).click(right)
    await action("format").hover()
    assert.equal(await action("bold").getAttribute("role"), "menuitemcheckbox")
    assert.equal(await action("bold").getAttribute("aria-checked"), "true")
    assert.equal(await action("italic").getAttribute("aria-checked"), "false")
    await press("Escape")
    await mount()
    await cell(1,0).locator("b").click()
    await press("Home ArrowRight ArrowRight ArrowRight Shift+F10")
    await action("format").hover()
    assert.equal(await action("bold").getAttribute("aria-checked"), "true")
    assert.equal(await read(),original)
  })

  await t.test("format a rectangle, choose a color and clear formatting without changing targets", async () => {
    await mount()
    await drag(cell(1,0), cell(2,2))
    await cell(1,1).click(right)
    await action("format").hover()
    await action("highlight").hover()
    await action("highlightBlue").click()
    assert.equal(await count(), 6)
    assert.equal((await read()).match(/==🔵/gu)?.length, 5)
    assert.ok((await read()).includes("==🔵[[Compare\\|Link]]=="))
    assert.equal(await cell(1,2).textContent(), "Link")
    await checkUndo()

    await mount("render")
    await drag(cell(1,0), cell(2,2))
    await cell(1,1).click(right)
    assert.deepEqual(await page.evaluate(() => [context.kind, context.textSelection, context.alignment]), ["selection",null,"right"])
    await page.evaluate(() => invoke("clearFormatting"))
    assert.equal(await read(), original.replace("**B**", "B"))
    assert.equal(await count(), 6)
    await press("ControlOrMeta+b")
    assert.equal(await count(), 6)
    assert.equal((await read()).match(/\*\*/g).length, 10)
    await press("ControlOrMeta+b")
    assert.equal(await read(), original.replace("**B**", "B"))
    await page.evaluate(() => undo())
    assert.equal((await read()).match(/\*\*/g).length, 10)
  })

  await t.test("rectangle commands use the source selection, even with one cursor and an empty first cell", async () => {
    const row = "|    | **open | **bold** |"
    const doc = original.replace("| A | 10 | |", row)
    await mount("renderSingle", doc)
    await drag(cell(2,2), cell(2,0))
    await cell(2,1).click(right)
    await page.evaluate(() => invoke("bold"))
    assert.equal(await read(), doc.replace(row, "|    | open | bold |"))
    assert.equal(await count(), 3)
    await checkUndo(doc)
    await mount("render", doc)
    await drag(cell(2,0), cell(2,2))
    await press("ControlOrMeta+/")
    assert.equal(await read(), doc.replace(row, "|    | %%**open%% | %%**bold**%% |"))
    assert.equal(await count(), 3)
    await press("ControlOrMeta+/")
    assert.equal(await read(), doc)
  })

  await t.test("clear formatting handles unfinished styles, escaped wiki aliases and soft breaks in one edit", async () => {
    const row = "|  **open  | *b*<br>==🟠c== | ![[a.jpg\\|300]] |"
    const doc = original.replace("| A | 10 | |", row)
    await mount("render", doc)
    await drag(cell(2,2), cell(2,0))
    await cell(2,1).click(right)
    await page.evaluate(() => invoke("clearFormatting"))
    assert.equal(await read(), doc.replace(row, "|  open  | b<br>c | ![[a.jpg\\|300]] |"))
    assert.equal(await count(), 3)
    await checkUndo(doc)
  })

  await t.test("clear formatting maps a single edited cell through its delimiters before the next key", async () => {
    const row = "| **word**<br>rest | plain | more |"
    const doc = original.replace("| A | 10 | |", row)
    await mount("render", doc)
    const a = await cell(2,0).boundingBox(), b = await cell(2,2).boundingBox()
    await page.mouse.move(a.x+10, a.y+10)
    await page.mouse.down()
    await page.mouse.move(b.x+10, b.y+10, {steps:10})
    await page.mouse.up()
    assert.deepEqual((await current()).slice(2,5), ["**word**\nrest",2,6])
    await cell(2,1).click(right)
    await page.evaluate(() => invoke("clearFormatting"))
    assert.deepEqual((await current()).slice(2,5), ["word\nrest",0,4])
    assert.equal(await count(), 3)
    await press("ArrowLeft")
    assert.deepEqual((await current()).slice(2,5), ["word\nrest",0,0])
    await checkUndo(doc)
  })

  await t.test("reapplying a rectangle color removes it only when every nonempty value shares it", async () => {
    const row = "| ==🟢hello== | ==🟩world== |  |"
    const doc = original.replace("| A | 10 | |", row)
    await mount("render", doc)
    await drag(cell(2,0), cell(2,2))
    await cell(2,1).click(right)
    await page.evaluate(() => invoke("highlightGreen"))
    assert.equal(await read(), doc.replace(row, "| hello | world |  |"))
    assert.equal(await count(), 3)
    await checkUndo(doc)
  })

  await t.test("right-click keeps a range inside it, picks a new offset outside and distinguishes padding", async () => {
    await mount("render")
    const field = cell(0,0)
    await field.click()
    await press("Home")
    const box = await field.boundingBox()
    await page.mouse.click(box.x + 26, box.y + 10, right)
    assert.deepEqual(await page.evaluate(() => [context.trigger, context.onPadding, context.textSelection.head]),
      ["pointer",false,2])
    await press("Home Shift+ArrowRight Shift+ArrowRight")
    await page.mouse.click(box.x + 17, box.y + 10, right)
    assert.deepEqual(await page.evaluate(() => [context.textSelection.anchor,context.textSelection.head]), [0,2])
    await page.mouse.click(box.x + 48, box.y + 10, right)
    assert.deepEqual(await page.evaluate(() => [context.textSelection.anchor,context.textSelection.head]), [3,3])
    await page.mouse.click(box.x + 3, box.y + 10, right)
    assert.deepEqual(await page.evaluate(() => [context.onPadding,events.at(-1).at(-1).includes("row")]), [true,false])
    await press("Shift+F10")
    assert.deepEqual(await page.evaluate(() => [context.trigger,events.at(-1).at(-1).includes("row")]), ["keyboard",true])
    assert.equal(await read(), original)
  })

  await t.test("menu paste uses the same HTML, URL, plain text and table policies as keyboard paste", async () => {
    async function paste(data, command = "paste") {
      await mount("render")
      await cell(1,1).click()
      await press("ControlOrMeta+a Shift+F10")
      await page.evaluate(([data,command]) => {
        Object.defineProperty(navigator, "clipboard", {configurable:true, value:{
          read: async () => [{ types:Object.keys(data), getType:async type => new Blob([data[type]]) }],
          readText: async () => data["text/plain"],
        }})
        try { invoke(command) } finally { delete navigator.clipboard }
      }, [data,command])
      await page.waitForFunction(() => read() !== window.original)
    }
    await page.evaluate(doc => { window.original = doc }, original)
    const both = {"text/plain":"Hello", "text/html":"<strong>Hello</strong>"}
    await paste(both)
    assert.equal(await read(), original.replace(" 2 ", " **Hello** "))
    await checkUndo()
    await paste(both, "pastePlain")
    assert.equal(await read(), original.replace(" 2 ", " Hello "))
    await paste({"text/plain":"https://example.org"})
    assert.equal(await read(), original.replace(" 2 ", " [2](https://example.org) "))
    await paste({"text/plain":"a\tb"})
    assert.equal(await read(), original.replace(" 2 ", " a\tb "))
    await paste({"text/tab-separated-values":"red\tblue"})
    assert.match(await read(), /B\*\* \| red \| blue \|/)
    await checkUndo()
  })

  await t.test("editing menus target unescaped cell text and restore focus for a host command", async () => {
    await mount("render")
    await cell(1,2).click(right)
    assert.deepEqual(await page.evaluate(() => [context.kind,context.cellText,context.text]), ["cell","[[Compare|Link]]","[[Compare\\|Link]]"])
    await cell(2,0).click()
    await press("ControlOrMeta+a Shift+F10")
    assert.deepEqual(await page.evaluate(() => [context.kind,context.cellText,context.textSelection.from,context.textSelection.to]), ["text","A",0,1])
    await page.evaluate(() => invoke("externalLink"))
    assert.equal(await read(), original.replace("| A |", "| [A]() |"))
    assert.deepEqual(await current(), [2,0,"[A]()",4,4,true])
    await checkUndo()

    await mount()
    await cell(2,1).click()
    await press("ControlOrMeta+a Shift+F10")
    await action("format").hover()
    await action("bold").click()
    assert.deepEqual(await current(), [2,1,"**10**",2,4,true])
    assert.equal(await read(), original.replace("10", "**10**"))
    await checkUndo()
  })

  await t.test("arrows inside and across the grid, reverse Tab insertion, exact soft-break offsets", async () => {
    await mount()
    await select(7)
    for (const [key, expected] of [
      ["ArrowDown", [0,0,"Name",0,0]],
      ["ArrowDown", [1,0,"**B**",0,0]],
      ["ArrowLeft", [0,2,"Ref",3,3]],
      ["ArrowRight", [1,0,"**B**",0,0]],
      ["Tab", [1,1,"2",0,1]],
      ["ArrowRight", [1,1,"2",1,1]],
      ["ArrowDown", [2,1,"10",0,0]],
      ["ArrowUp", [1,1,"2",0,0]],
      ["Enter", [2,1,"10",0,2]],
      ["ArrowDown", [2,1,"10",2,2]],
    ]) {
      await press(key)
      assert.deepEqual(await current(), [...expected,true], key)
    }
    await press("ArrowDown")
    assert.equal(await current(), null)
    assert.equal(await page.evaluate(() => parentSelection().head), original.indexOf("\n\nAfter") + 1)
    await press("ArrowUp")
    assert.deepEqual(await current(), [2,0,"A",0,0,true])
    assert.equal(await read(), original)
    await press("ArrowUp ArrowUp Shift+Tab")
    assert.deepEqual(await current(), [0,2,"",0,0,true])
    assert.equal(await get("tr").count(), 4)
    await checkUndo()

    await mount()
    await cell(1,1).click()
    await press("Tab ArrowRight Shift+Enter")
    await page.keyboard.type("abc")
    assert.deepEqual(await current(), [1,2,"[[Compare|Link]]\nabc",20,20,true])
    assert.equal(await read(), original.replace("Link]]", "Link]]<br>abc"))
    assert.equal(await page.evaluate(() => parentSelection().head), (await read()).indexOf("abc") + 3)
    await press("ArrowDown ArrowUp")
    assert.deepEqual(await current(), [1,2,"[[Compare|Link]]\nabc",17,17,true])
  })

  await t.test("vertical movement at a soft wrap leaves the cell when the next step stays on its row", async () => {
    const doc = "intro\n\n| A long heading with several words that will break in narrow screens | B | more |\n| :--- | ---: | :---: |\n| word word word word word word word word word word | [[t\\|Long wiki alias]] and another word | 12 34 56 78 90 |\n| last example with **bold** and *italic* here | **bold**<br>fine | x<br>z |\n\nend"
    await mount("", doc)
    await page.evaluate(() => { view.dom.style.width = "360px"; view.requestMeasure() })
    await cell(1,1).click()
    await press("ControlOrMeta+a ArrowRight")
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await press("ArrowUp")
    assert.deepEqual(await current(), [0,1,"B",0,0,true])
    await cell(1,0).click()
    await press("ControlOrMeta+a ArrowRight ArrowUp")
    const position = await current()
    assert.deepEqual(position.slice(0,2), [1,0])
    assert.ok(position[3] < position[2].length)
    assert.equal(await read(), doc)
  })

  await t.test("table recognition respects paragraphs, headings and the original row boundaries", async () => {
    const table = "| A | B |\n| --- | --- |\n| X | Y |"
    for (const prefix of ["before\n", "- list\n", "> quote\n", "---\n", "%% comment %%\n", "```\ncode\n```\n"]) {
      await mount("", prefix + table)
      assert.equal(await get("table").count(), 0, prefix)
      assert.equal(await read(), prefix + table)
    }
    for (const prefix of ["before\n\n", "# Title\n", "Title\n=====\n", "Title\n---\n"]) {
      const doc = prefix + table + "\nAfter **unrelated** text | still here"
      await mount("", doc)
      assert.equal(await get("tr").count(), 2, prefix)
      assert.equal(await get(".cm-lp-strong").textContent(), "unrelated")
      await cell(1,0).click()
      await press("End q")
      assert.equal(await read(), doc.replace(" X ", " Xq "))
    }
    const raw = "before\n\nA|B\n---|---\nX|Y\n> quote | untouched"
    await mount("", raw)
    await cell(1,0).click()
    await press("ControlOrMeta+a Backspace")
    assert.equal(await get("tr").count(), 2)
    assert.equal(await read(), raw.replace("X|Y"," |Y"))
    await press("Enter")
    assert.equal(await get("tr").count(), 3)
    assert.equal(await read(), raw.replace("X|Y"," |Y\n  |  "))
  })

  await t.test("typing a block marker in an unbordered row preserves focus, following cells and history", async () => {
    const doc = "Before\n\nA|B\n---|---\n1|[[a\\|b]]\n2|{{verbatim}}\n\nAfter {{unchanged}}"
    for (const [row, value] of [[0,"# title"], [1,"- item"], [1,"> quote"], [1,"%%comment%%"]]) {
      await mount("", doc)
      await cell(row,0).click()
      await press("ControlOrMeta+a")
      if (value.startsWith("%%")) await press("Backspace")
      await page.keyboard.type(value)
      assert.deepEqual(await current(), [row,0,value,value.length,value.length,true])
      assert.equal(await get("tr").count(), 3)
      assert.ok((await read()).includes("|[[a\\|b]]|\n|2|{{verbatim}}|"))
      await press("Tab")
      assert.equal((await current())[2], row ? "[[a|b]]" : "B")
      await checkUndo(doc)
    }
  })

  await t.test("opt-in alignment distinguishes cell entry, menu, Source and history", async () => {
    const raw = "intro\n\nA|B\n---|---\nabc|de\n\nend"
    const aligned = "intro\n\n| A   | B   |\n| --- | --- |\n| abc | de  |\n\nend"
    await mount("aligned", raw)
    await cell(0,0).click(right)
    await press("Escape")
    assert.equal(await read(), raw)
    await page.evaluate(() => mode("source"))
    await select(raw.indexOf("abc") + 2)
    await page.evaluate(() => mode("live"))
    assert.deepEqual(await current(), [1,0,"abc",2,2,true])
    assert.equal(await read(), raw)
    await select(0)
    await cell(0,0).click()
    assert.equal(await read(), aligned)
    assert.equal(await page.evaluate(() => parentSelection().head), 10)
    await press("Tab")
    assert.deepEqual(await current(), [0,1,"B",0,1,true])
    await page.keyboard.type("x")
    assert.equal(await read(), aligned.replace("B","x"))
    await press("ControlOrMeta+z")
    assert.equal(await read(), aligned)
    assert.deepEqual(await current(), [0,1,"B",0,1,true])
    await press("ControlOrMeta+z")
    assert.equal(await read(), raw)
    assert.equal(await current(), null)
    await press("ControlOrMeta+Shift+z")
    assert.equal(await read(), aligned)
    await mount("refuseAlign", raw)
    await cell(0,0).click()
    await page.keyboard.type("z")
    assert.equal(await read(), raw)
    assert.equal((await current())[2], "A")
  })

  await t.test("typing updates just the active column, including the Markdown offsets of spaces", async () => {
    const raw = "intro\n\n| A     | B     | C     | D     |\n| ----- | :---- | :---: | ----: |\n" +
      "| one   | two   |  two  |   two |\n| aaaaa | bbbbb | ccccc | ddddd |\n\nend"
    await mount("aligned", raw)
    await cell(0,0).click()
    assert.equal(await read(), raw)
    await press("Tab")
    await page.keyboard.type("x")
    assert.equal(await read(), raw.replace("B","x"))
    await press("Tab ControlOrMeta+a Backspace")
    const row = () => page.evaluate(() => view.state.doc.line(3).text)
    assert.equal(await row(), "| A     | x     |       | D     |")
    assert.equal(await page.evaluate(() => parentSelection().head), 7 + 17 + 3)
    await press("Tab ControlOrMeta+a Backspace")
    assert.equal(await page.evaluate(() => parentSelection().head), 7 + 25 + 6)
    await press("Home")
    await page.keyboard.type(" abcde")
    assert.equal(await row(), "| A     | x     |       |  abcde |")
    assert.equal(await page.evaluate(() => parentSelection().head), 7 + 25 + 7)
    // Home stops at the first non-space, then at the absolute start.
    await press("Home")
    assert.equal(await page.evaluate(() => parentSelection().head), 7 + 25 + 2)
    await press("Home")
    assert.equal(await page.evaluate(() => parentSelection().head), 7 + 25 + 1)
    await press("Tab")
    assert.equal(await row(), "| A     | x     |       | abcde |")
    assert.ok((await read()).includes("ddddd"))
  })

  await t.test("formatting keeps one Markdown selection per value until navigation realigns the columns", async () => {
    await mount("aligned")
    await drag(cell(1,2),cell(0,0))
    await cell(0,0).click(right)
    await action("format").hover()
    await action("bold").click()
    const selections = () => page.evaluate(() => view.state.selection.ranges.map(r => view.state.sliceDoc(r.from,r.to)))
    assert.deepEqual(await selections(),["Name","Qty","Ref","B","2","[[Compare\\|Link]]"])
    assert.equal(await count(),6)
    assert.equal((await read()).split("\n")[3],"| :---- | --: | :---------------: |")
    await press("ArrowDown")
    assert.equal(await count(),0)
    assert.deepEqual(await selections(),[""])
    assert.equal((await read()).split("\n")[3],"| :------- | ------: | :-------------------: |")
    assert.deepEqual((await current()).slice(0,3),[1,2,"**[[Compare|Link]]**"])
    await mount("aligned")
    await drag(cell(0,0),cell(1,2))
    await cell(0,0).click(right)
    await action("clear").click()
    const lines = (await read()).split("\n")
    assert.equal(lines[2],"|       |     |                   |")
    assert.equal(lines[3],"| :---- | --: | :---------------: |")
    assert.equal(lines[4],lines[2])
    assert.equal(await count(),6)
  })

  await t.test("aligned edits preserve positions in other columns and undo retyping the selected value", async () => {
    const raw = "intro\n\n| A   |   B |\n| --- | --: |\n| abc |   y |\n\nend"
    await mount("aligned", raw)
    await cell(0,0).click()
    await press("Tab Tab Tab")
    await page.keyboard.type("y")
    await press("Tab")
    assert.equal(await get("tr").count(), 3)
    await press("ControlOrMeta+z")
    assert.equal(await read(), raw)
    assert.deepEqual(await current(), [1,1,"y",0,1,true])
    await press("Shift+Tab End")
    await page.evaluate(() => events.length = 0)
    await page.keyboard.type("d")
    const changes = await page.evaluate(() => events)
    assert.equal(changes.length, 3)
    for (const [from,to] of changes) for (const value of ["B","y"]) {
      const pos = raw.indexOf(value)
      assert.ok(pos < from || pos >= to)
    }
    await press("End")
    await page.keyboard.type("e")
    await press("ControlOrMeta+z")
    assert.equal((await current())[2],"abcd")
    await press("ControlOrMeta+z")
    assert.equal(await read(), raw)
    await mount("aligned",original)
    await drag(cell(2,2),cell(1,0))
    await press("Delete")
    assert.equal(await read(),"Before\n\n| Name  | Qty |        Ref        |\n" +
      "| :---- | --: | :---------------: |\n\n\nAfter {{unchanged}}")
  })

  await t.test("alignment leaves neighboring Markdown intact and never absorbs an adjacent pipe row", async () => {
    const doc = "intro\n\nA|B\n---|---\n|c|d|\n\nend"
    await mount("aligned", doc)
    await cell(0,0).click()
    assert.equal(await read(), doc)
    await press("End")
    await page.keyboard.type("x")
    assert.equal(await read(), doc.replace("A", "Ax"))
    assert.equal(await get("tr").count(), 1)
    const ragged = "intro\n\n| A | B | Longer |\n| --- | :-- |\n| c |\n|d|e|{{unknown}}|\n\nend"
    await mount("aligned", ragged)
    await cell(0,0).click()
    assert.equal(await read(), "intro\n\n| A   | B   | Longer      |\n| --- | :-- | ----------- |\n" +
      "| c   |     |             |\n| d   | e   | {{unknown}} |\n\nend")
    assert.equal(await cell(2,2).textContent(), "{{unknown}}")
    await press("ControlOrMeta+z")
    assert.equal(await read(), ragged)
  })

  await t.test("empty unpadded header slots stay raw but clearing a real header keeps the grid", async () => {
    await mount("", "x\n\n|A||B|\n|---|---|---|\n|a|b|c|")
    assert.equal(await get("table").count(), 0)
    const raw = "x\n\n|A|B|C|\n|---|---|---|\n|a||c|"
    await mount("", raw)
    await cell(0,1).click()
    await press("ControlOrMeta+a Backspace")
    assert.equal(await get("tr").count(), 2)
    assert.equal(await read(), raw.replace("|B|", "| |"))
    await press("ControlOrMeta+z")
    assert.equal(await read(), raw)
    await mount("", "x\n\n|a\\||b|\n|---|---|\n|a|b|")
    assert.equal(await cell(0,0).textContent(), "a|")
  })

  await t.test("uneven tables preserve all cells and write only the affected row", async () => {
    const raw = "x\n\n| A | B | Header |\n| --- | --- |\n| c |\n| d | e | {{unknown}} |\ntext"
    await mount("", raw)
    assert.equal(await get("th").count(), 3)
    assert.equal(await cell(2,2).textContent(), "{{unknown}}")
    await cell(1,2).click()
    assert.equal(await read(), raw)
    await page.keyboard.type("new")
    assert.equal(await read(), raw.replace("| c |", "| c |  | new |"))
    await press("ControlOrMeta+z")
    assert.equal(await read(), raw)
  })

  await t.test("a Source range in one cell restores its direction through pipes, padding and breaks", async () => {
    const doc = "intro\n\n| A | B |\n| --- | --- |\n| [[n\\|X]]<br>cd | two |\n\nend"
    const start = doc.indexOf("[[")
    const positions = [[-1,0],[0,0],[1,1],[2,2],[3,3],[4,3],[5,4],[6,5],[7,6],
      [8,7],[9,7],[10,7],[11,7],[12,8],[13,9],[14,10],[15,10]]
    await mount("", doc)
    for (const [pos, offset] of positions) {
      await page.evaluate(() => mode("source"))
      await select(start + pos)
      await page.evaluate(() => mode("live"))
      assert.deepEqual(await current(), [1,0,"[[n|X]]\ncd",offset,offset,true], String(pos))
      assert.equal(await page.evaluate(() => parentSelection().head), start + pos)
    }
    await select(start + 14, start + 5)
    assert.deepEqual(await current(), [1,0,"[[n|X]]\ncd",10,4,true])
    await select(start + 5, start + 17)
    assert.equal(await current(), null)
    assert.equal(await page.evaluate(() => parentSelection().anchor), start + 5)
    assert.equal(await page.evaluate(() => parentSelection().head), start + 17)
    await select(doc.indexOf("---"))
    assert.deepEqual(await current(), [1,0,"[[n|X]]\ncd",8,8,true])
    await select(0)
    await select(doc.indexOf("---"))
    assert.deepEqual(await current(), [0,0,"A",0,0,true])
    assert.equal(await read(), doc)
  })

  await t.test("replacing a selection across a table keeps the first character and restores direction on undo", async () => {
    const grid = "| A   | B   |\n| --- | --- |\n| 1   | 2   |"
    for (const [prefix, selected, suffix, gap = ""] of [
      ["", grid, ""],
      ["", grid, "\n\nafter"],
      ["", grid + "\n", "\nafter"],
      ["before\n\n", grid, ""],
      ["before\n\n", grid + "\n", "\n" + grid + "\n\nafter", "\n"],
      ["\n" + grid, "\n", ""],
      ["before\n\n" + grid, "\n", "\nnext"],
    ]) {
      const doc = prefix + selected + suffix
      const start = prefix.length, end = start + selected.length
      for (const [anchor, head] of [[start, end], [end, start]]) {
        await mount("", doc)
        await select(anchor, head)
        await page.keyboard.type("abc")
        const result = prefix + "abc" + gap + suffix
        assert.equal(await read(), result)
        assert.ok(await page.evaluate(() => undo()))
        assert.equal(await read(), doc)
        const restored = await page.evaluate(() => parentSelection().toJSON())
        assert.deepEqual([restored.anchor, restored.head], [anchor,head])
        assert.ok(await page.evaluate(() => redo()))
        assert.equal(await read(), result)
      }
    }
    await mount("", grid + "\n\nafter")
    await select(0,grid.length)
    await page.keyboard.type("(x")
    assert.equal(await read(), "(x)\n\nafter")
    await mount("filtered", grid + "\n\nafter")
    await select(0,grid.length)
    await page.keyboard.type("!")
    assert.equal(await read(), grid + "\n\nafter")
  })

  await t.test("vertical entry uses the Markdown column, including escaped pipes and soft breaks", async () => {
    const title = "## A sufficiently long title"
    const after = "The last paragraph is long enough"
    const doc = title + "\n| Foo | Bar |\n|---|---|\n| first<br>last | x\\|y |\n" + after
    for (const [direction, offset, expected] of [
      ["Down", 0, [0,0,"Foo",0]],
      ["Down", 6, [0,0,"Foo",3]],
      ["Down", 7, [0,1,"Bar",0]],
      ["Down", 10, [0,1,"Bar",2]],
      ["Down", 22, [0,0,"Foo",0]],
      ["Up", 0, [1,0,"first\nlast",6]],
      ["Up", 4, [1,0,"first\nlast",2]],
      ["Up", 8, [1,0,"first\nlast",5]],
      ["Up", 11, [1,0,"first\nlast",6]],
      ["Up", 20, [1,1,"x|y",1]],
      ["Up", 21, [1,1,"x|y",2]],
      ["Up", 26, [1,0,"first\nlast",6]],
    ]) {
      await mount("", doc)
      await select((direction === "Up" ? doc.indexOf(after) : 0) + offset)
      await press("Arrow" + direction)
      assert.deepEqual((await current()).slice(0,4), expected, direction + " at " + offset)
      assert.equal(await read(), doc)
    }
  })

  await t.test("collapsing a document selection on a delimiter enters the correct side of the table", async () => {
    const start = original.indexOf("|"), end = original.lastIndexOf("|") + 1
    const separator = original.indexOf("---")
    for (const [before, target, row] of [
      [start, separator, 0], [start+1, separator, 2], [separator, end, 2],
      [end, end, 2], [end, start, 2], [start, start, 0],
    ]) {
      await mount()
      await select(0,before)
      await select(target)
      assert.deepEqual((await current()).slice(0,2), [row,0], [before,target].join(" to "))
      assert.equal(await read(), original)
    }
    await mount()
    await select(start,end)
    await press("ArrowRight")
    assert.deepEqual(await current(), [2,0,"A",0,0,true])
    await mount()
    await select(start-1,start)
    await press("Enter")
    assert.deepEqual(await current(), [0,0,"Name",0,0,true])
    assert.equal(await read(), original)
    await mount("", original.slice(0, end) + "\nlast")
    await select(end+2)
    await press("ControlOrMeta+d")
    assert.deepEqual(await current(), [2,0,"A",0,0,true])
    assert.equal(await read(), original.slice(0, end))
  })

  await t.test("selection does not jump into a header when typing the separator", async () => {
    const header = "intro\n\n| one | two |\n"
    await mount("", header)
    await select(header.length)
    await page.keyboard.type("| --- | --- |")
    assert.equal(await read(), header + "| --- | --- |")
    assert.equal(await current(), null)
    await press("Enter")
    assert.equal(await read(), header + "| --- | --- |\n")
    await page.keyboard.type("|")
    assert.deepEqual(await current(), [1,0,"",0,0,true])
    await page.keyboard.type("abc")
    assert.equal(await cell(0,0).textContent(), "one")
    assert.deepEqual(await current(), [1,0,"abc",3,3,true])
  })

  await t.test("a grid occupying the whole document leaves an editable caret after the separator", async () => {
    const header = "| first | second |\n"
    const separator = "| --- | --- |"
    await mount("", header)
    await select(header.length)
    await page.keyboard.type(separator)
    assert.equal(await read(), header + separator)
    assert.equal(await current(), null)
    assert.equal(await get("tr").count(), 1)
    assert.ok(await page.evaluate(() => getSelection().anchorNode !== null))
    await press("ArrowRight ArrowDown")
    assert.equal(await current(), null)
    assert.equal(await page.evaluate(() => parentSelection().head), header.length + separator.length)
    await press("Enter")
    await page.keyboard.type("|abc")
    assert.deepEqual(await current(), [1,0,"abc",3,3,true])
  })

  await t.test("restoring the blank line between tables leaves navigation and typing in the document", async () => {
    const grid = "| A   | B   |\n| --- | --- |\n| 1   | 2   |"
    const prefix = "before\n\n" + grid
    const doc = prefix + "\n\n" + grid + "\n\nafter"
    for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "abc"]) {
      await mount("", doc)
      await select(prefix.length + 1, prefix.length)
      await press("Backspace")
      assert.equal(await read(), doc)
      assert.equal(await current(), null)
      assert.equal(await page.evaluate(() => parentSelection().head), prefix.length)
      if (key === "abc") {
        await page.keyboard.type(key)
        assert.equal(await read(), prefix + "\nabc\n\n" + grid + "\n\nafter")
        assert.equal(await get("table").count(), 2)
        assert.ok(await page.evaluate(() => undo()))
        assert.equal(await read(), doc)
      } else {
        await press(key)
        assert.equal(await read(), doc)
        if (key === "ArrowLeft") assert.deepEqual(await current(), [1,1,"2",1,1,true])
        else if (key === "ArrowUp") assert.deepEqual(await current(), [1,0,"1",0,0,true])
        else {
          assert.equal(await current(), null)
          assert.equal(await page.evaluate(() => parentSelection().head), prefix.length + 1)
        }
      }
    }
  })

  await t.test("typing and pasting preserve the separator above a grid in the same history step", async () => {
    const start = original.indexOf("|")
    for (const [anchor, head, paste] of [[start-1,start-1,false],[start-1,start-2,false],[start-2,start-1,true]]) {
      await mount()
      await select(anchor,head)
      if (paste) await page.evaluate(() => clip("paste", {"text/plain":"add"}))
      else await page.keyboard.type("add")
      const from = Math.min(anchor,head)
      assert.equal(await read(), original.slice(0,from) + "add\n\n" + original.slice(start))
      assert.equal(await page.evaluate(() => parentSelection().head), from + 3)
      assert.equal(await current(), null)
      assert.equal(await get("tr").count(), 3)
      await checkUndo()
    }
    await mount()
    await select(start-1,start-2)
    await press("Delete")
    assert.equal(await read(), original)
    assert.equal(await page.evaluate(() => parentSelection().head), start-2)
    await page.evaluate(() => mode("source"))
    await select(start-1)
    await page.keyboard.type("add")
    assert.equal(await read(), original.replace("Before\n\n", "Before\nadd\n"))
    await mount()
    await page.evaluate(pos => view.dispatch({ changes: { from: pos, insert: "host" } }), start-1)
    assert.equal(await read(), original.replace("Before\n\n", "Before\nhost\n"))
  })

  await t.test("multiple cursors preserve independent tables and don't duplicate separators", async () => {
    const doc = original + "\n\n" + original
    await mount("", doc)
    const positions = [doc.indexOf("|")-1, doc.indexOf("|",original.length)-1]
    await page.evaluate(p => cursors(p), positions)
    await page.keyboard.type("x")
    assert.equal(await read(), doc.replaceAll("Before\n\n", "Before\nx\n\n"))
    assert.deepEqual(await page.evaluate(() => view.state.selection.ranges.map(r => r.head)), [positions[0]+1,positions[1]+3])
    assert.equal(await get(".cm-lp-table").count(), 2)
    await checkUndo(doc)
  })

  await t.test("Backspace below a grid selects it first and one undo restores all Markdown", async () => {
    const start = original.indexOf("|"), after = original.indexOf("\n\nAfter") + 1
    for (const [pos, key] of [[start-2, "Delete"], [start-1, "Delete"], [start-1, "Backspace"]]) {
      await mount()
      await select(pos)
      await press(key)
      assert.equal(await read(), original)
      assert.equal(await page.evaluate(() => parentSelection().head), key === "Delete" ? pos : pos - 1)
    }
    await mount()
    await select(after)
    await press("Backspace")
    assert.deepEqual(await page.evaluate(() => [parentSelection().anchor, parentSelection().head]), [after, start])
    assert.equal(await get(".cm-lp-table-selected").count(), 1)
    assert.equal(await read(), original)
    await press("Backspace")
    assert.equal(await read(), original.slice(0,start) + original.slice(after))
    await press("ControlOrMeta+z")
    assert.equal(await read(), original)
    assert.equal(await get("tr").count(), 3)
  })

  await t.test("Ctrl-H on macOS selects the grid before deleting it", {skip: process.platform !== "darwin"}, async () => {
    const start = original.indexOf("|"), after = original.indexOf("\n\nAfter") + 1
    for (const command of ["Control+h","Control+Alt+h"]) {
      await mount()
      await select(after)
      await press(command)
      assert.deepEqual(await page.evaluate(() => [parentSelection().anchor, parentSelection().head]), [after, start])
      assert.equal(await get(".cm-lp-table-selected").count(), 1)
      assert.equal(await read(), original)
    }
  })

  await t.test("an arrow down from the final row creates an undoable line at EOF", async () => {
    const doc = original.slice(0, original.lastIndexOf("|") + 1)
    await mount("", doc)
    await cell(2,1).click()
    await press("ArrowDown")
    assert.equal(await current(), null)
    assert.equal(await read(), doc + "\n")
    assert.equal(await page.evaluate(() => parentSelection().head), doc.length + 1)
    await press("ControlOrMeta+z")
    assert.equal(await read(), doc)
  })

  await t.test("page and document shortcuts leave the cell and extend from its Markdown position", async () => {
    const mac = process.platform === "darwin"
    const up = ["ControlOrMeta+Home", "PageUp", ...mac ? ["Meta+ArrowUp", "Control+ArrowUp"] : []]
    const down = ["ControlOrMeta+End", "PageDown", ...mac ? ["Meta+ArrowDown", "Control+ArrowDown"] : []]
    for (const [keys, edge] of [[up, 0], [down, original.length]]) {
      for (const key of keys) for (const extend of [false, true]) {
        await mount()
        await cell(1,1).click()
        await press("Home")
        const start = original.indexOf("2 |")
        assert.equal(await page.evaluate(() => parentSelection().head), start)
        await press((extend ? "Shift+" : "") + key)
        assert.deepEqual(await page.evaluate(() => [parentSelection().anchor, parentSelection().head, view.hasFocus]),
          [extend ? start : edge, edge, true], key)
        assert.equal(await current(), null)
        assert.equal(await read(), original)
      }
    }
    await mount()
    await cell(0,0).click()
    await press("Tab PageDown")
    assert.deepEqual(await current(), [0,1,"Qty",3,3,true])
    await press("PageDown")
    assert.equal(await current(), null)
  })

  await t.test("Option arrows navigate a multiline cell without moving or copying its text",
    { skip: process.platform !== "darwin" }, async () => {
      const text = "long one\ntwo three"
      const doc = original.replace("**B**", text.replace("\n", "<br>"))
      await mount("", doc)
      await cell(1,0).click()
      await press("ControlOrMeta+a ArrowRight Alt+ArrowUp")
      assert.deepEqual(await current(), [1,0,text,9,9,true])
      await press("Shift+Alt+ArrowUp")
      assert.deepEqual(await current(), [1,0,text,9,0,true])
      await press("ArrowLeft Shift+Alt+ArrowDown")
      assert.deepEqual(await current(), [1,0,text,0,8,true])
      await press("ArrowRight Alt+ArrowDown Shift+Meta+ArrowRight")
      assert.deepEqual(await current(), [1,0,text,18,18,true])
      assert.equal(await count(), 0)
      await press("Control+ArrowRight")
      assert.deepEqual(await current(), [1,0,text,18,18,true])
      assert.equal(await read(), doc)
    })

  await t.test("Shift arrows grow and shrink the rectangle, ordinary arrows resume text entry", async () => {
    await mount()
    await select(7)
    await press("ArrowDown Shift+ArrowRight")
    assert.deepEqual(await current(), [0,0,"Name",0,1,true])
    assert.equal(await count(), 0)
    for (const [key,n] of [["Down",2],["Right",4],["Down",6],["Down",6],["Left",3],["Up",2],["Up",0]]) {
      await press("Shift+Arrow" + key)
      assert.equal(await count(), n, key)
    }
    await press("Shift+ArrowDown Shift+ArrowRight ArrowRight")
    assert.deepEqual(await current(), [1,1,"2",1,1,true])
    await press("Shift+ArrowRight")
    assert.equal(await count(), 2)
    await press("ArrowLeft")
    assert.deepEqual(await current(), [1,1,"2",0,0,true])
    assert.equal(await read(), original)
    await cell(2,2).click({ modifiers: ["Shift"] })
    assert.equal(await count(), 4)
    await cell(1,2).click(right)
    await action("clear").click()
    assert.equal(await read(), original.replace("2 | [[Compare\\|Link]]", " | ").replace("10 | |", " |  |"))
    await checkUndo()
  })

  await t.test("Shift-click focuses the rectangle and either Tab restores the original caret", async () => {
    for (const key of ["Tab","Shift+Tab"]) {
      await mount("render")
      await cell(1,1).click()
      await press("Home")
      await cell(2,2).click({ modifiers: ["Shift"] })
      assert.equal(await count(), 4)
      assert.equal(await page.evaluate(() => document.activeElement.tagName), "TABLE")
      await press("a Backspace ArrowRight")
      assert.equal(await count(), 4)
      assert.equal(await read(), original)
      const block = await page.evaluate(() => clip("copy"))
      assert.deepEqual(JSON.parse(block["obsidian/table"]).rows, [["2","[[Compare\\|Link]]"],["10",""]])
      await press(key)
      assert.deepEqual(await current(), [1,1,"2",0,0,true])
      assert.equal(await count(), 4)
      await press("Shift+F10")
      assert.equal(await page.evaluate(() => context.kind), "selection")
      assert.equal(await read(), original)
    }
  })

  await t.test("keyboard focus moves independently of a selected block until an unmodified arrow", async () => {
    await mount()
    await cell(0,0).click()
    await press("End Shift+ArrowRight Shift+ArrowDown Tab")
    assert.equal(await count(), 4)
    assert.deepEqual(await current(), [0,1,"Qty",0,3,true])
    await press("Tab Enter Escape")
    assert.equal(await count(), 4)
    assert.deepEqual(await current(), [1,2,"[[Compare|Link]]",16,16,true])
    await press("ArrowRight")
    assert.equal(await count(), 0)
    assert.deepEqual(await current(), [1,1,"2",1,1,true])
    assert.equal(await read(), original)
    await press("Shift+ArrowRight Shift+ArrowDown")
    await page.waitForFunction(() => cellLocked())
    await press("a Shift+Enter b")
    assert.equal(await read(), original)
    assert.equal(await count(), 4)
    await press("ArrowLeft a")
    assert.equal(await read(), original.replace("| 2 |", "| a2 |"))
    assert.equal(await count(), 0)
    await checkUndo()
  })

  await t.test("a copied rectangle keeps source column widths and only safe HTML destinations", async () => {
    const doc = "top\n\n| A | B | C |\n| --- | :---: | ---: |\n| Longest | 2 | City |\n| Last | 3 | Milan |\n\nend"
    await mount("", doc)
    await drag(cell(0,0),cell(0,2))
    const data = await page.evaluate(() => clip("copy"))
    assert.equal(data["text/plain"], "| A       |  B  |     C |\n| ------- | :-: | ----: |")
    assert.equal(data["text/plain"], data["text/markdown"])
    assert.deepEqual(JSON.parse(data["obsidian/table"]), { rows:[["A","B","C"]], alignment:[null,"center","right"] })
    assert.equal(await read(), doc)
    const links = "top\n\n| A | B |\n| --- | --- |\n| [[Page\\|Label]] | [Site](https://example.org) |\n| [[javascript:test\\|Bad]] | [No](data:text/html,test) |\n\nend"
    await mount("", links)
    await drag(cell(0,0),cell(2,1))
    const html = await page.evaluate(() => clip("copy")["text/html"])
    assert.match(html, /<a href="Page">Label<\/a>/)
    assert.match(html, /<a href="https:\/\/example.org">Site<\/a>/)
    assert.doesNotMatch(html, /javascript:|data:|data-lp-|class=|style=/)
    assert.equal(await read(), links)
  })

  await t.test("pointer selection, clipboard formats, expanding paste and delete", async () => {
    await mount()
    await drag(cell(1,2),cell(0,0))
    assert.equal(await count(), 6)
    const copied = await page.evaluate(() => clip("copy"))
    assert.equal(copied["text/plain"], copied["text/markdown"])
    assert.match(copied["text/html"], /<table>/)
    assert.deepEqual(JSON.parse(copied["obsidian/table"]), {
      rows:[["Name","Qty","Ref"],["**B**","2","[[Compare\\|Link]]"]],
      alignment:["left","right","center"],
    })
    await cell(2,1).click()
    await page.evaluate(data => clip("paste", data), copied)
    assert.equal(await get("tr").count(), 4)
    assert.equal(await get("th").count(), 4)
    assert.equal((await read()).match(/Compare\\\|Link/g).length, 2)
    await checkUndo()
    await mount()
    await drag(cell(1,0),cell(2,2))
    assert.equal(await count(), 6)
    await page.evaluate(() => clip("cut"))
    assert.equal(await get("tr").count(), 1)
    await checkUndo()
    await mount()
    await drag(cell(0,0),cell(2,2))
    await press("Backspace")
    assert.equal(await read(), "Before\n\n\n\nAfter {{unchanged}}")
    await checkUndo()
  })

  await t.test("right-clicking an edge opens only the actions for that row or column", async () => {
    await mount()
    const ids = () => get(".cm-lp-table-menu [data-action]").evaluateAll(nodes => nodes.map(n => n.dataset.action))
    const row = get(".cm-lp-row-handle"), column = get(".cm-lp-column-handle")
    assert.equal(await row.count(), 3)
    assert.equal(await column.count(), 3)
    await row.nth(1).click(right)
    assert.deepEqual(await ids(), ["addRowAbove","addRow","up","down","duplicateRow","removeRow"])
    await press("Escape")
    assert.equal(await read(), original)
    await column.nth(0).click(right)
    assert.deepEqual(await ids(), ["ascending","descending","addColumnBefore","addColumn","right",
      "alignLeft","alignCenter","alignRight","duplicateColumn","removeColumn"])
    await action("duplicateColumn").click()
    assert.deepEqual(await current(), [0,1,"Name",0,0,true])
    await checkUndo()
    await mount()
    await cell(2,2).click()
    await row.nth(0).click(right)
    assert.deepEqual(await ids(), ["addRowAbove","addRow","down","duplicateRow","removeRow"])
    await action("addRow").click()
    assert.deepEqual(await current(), [1,0,"",0,0,true])
    await checkUndo()
    await mount()
    await cell(2,2).click()
    await get(".cm-lp-addColumn").click()
    assert.deepEqual(await current(), [0,3,"",0,0,true])
    await get(".cm-lp-addRow").click()
    assert.deepEqual(await current(), [3,0,"",0,0,true])
  })

  await t.test("external grip menus capture the entire axis independently of an old rectangle", async () => {
    for (const kind of ["row","column"]) {
      await mount("render")
      await drag(cell(0,0), cell(1,1))
      await get(".cm-lp-" + kind + "-handle").nth(2).click(right)
      const row = kind === "row"
      assert.deepEqual(await page.evaluate(() => [context.kind, context.row, context.column, context.text,
        context.textSelection, context.selection, context.target, context.onPadding, events.length]),
        [kind, row ? 2 : 0, row ? 0 : 2, row ? "A" : "Ref", null, null, null, false, 1])
      const cells = await page.evaluate(() => {
        view.focus()
        const seen = []
        context.updateCells((text,r,c) => { seen.push([r,c]); return text + "|" })
        context.run("removeRow")
        return seen
      })
      assert.deepEqual(cells, row ? [[2,0],[2,1],[2,2]] : [[0,2],[1,2],[2,2]])
      assert.equal(await get("tr").count(), 3)
      assert.equal((await read()).split("\\|").length - original.split("\\|").length, 3)
      await checkUndo()
    }
  })

  await t.test("grips select and reorder complete rows and columns", async () => {
    await mount()
    await cell(1,1).hover()
    await get(".cm-lp-row-handle").nth(1).click()
    assert.deepEqual(await current(), [1, 0, "**B**", 0, 0, true])
    assert.equal(await count(), 3)
    await press("Escape")
    await cell(1,1).hover()
    await drag(get(".cm-lp-row-handle").nth(1), cell(2,0))
    assert.equal(await count(), 3)
    assert.deepEqual(await current(), [2, 0, "**B**", 0, 0, true])
    assert.ok((await read()).indexOf("| A |") < (await read()).indexOf("**B**"))
    await checkUndo()
    await mount()
    await cell(0,1).hover()
    await drag(get(".cm-lp-column-handle").nth(1), cell(0,0))
    assert.equal(await count(), 3)
    assert.deepEqual(await current(), [0, 0, "Qty", 0, 0, true])
    assert.match(await read(), /\| Qty \| Name \| Ref \|\n\| ---: \| :--- \| :---: \|/)
    await checkUndo()
  })

  await t.test("grip drags scroll a large table, stop on cancellation and keep the destination visible", async () => {
    const rows = Array.from({ length: 32 }, (_, i) =>
      "| " + Array.from({ length: 16 }, (_, j) => (i ? "R" + i : "Header") + "C" + j).join(" | ") + " |")
    rows.splice(1, 0, "| " + Array(16).fill("---").join(" | ") + " |")
    const doc = "Before\n\n" + rows.join("\n") + "\n\nAfter {{unchanged}}"
    async function setup() {
      await mount("", doc)
      await page.evaluate(() => {
        view.dom.style.height = "340px"
        view.dom.style.width = "430px"
        view.requestMeasure()
      })
      const outer = await get("body > .cm-editor").boundingBox()
      const box = await get(".cm-lp-table").boundingBox()
      return { bottom: outer.y + outer.height, right: box.x + box.width }
    }
    const grab = async loc => {
      const r = await loc.boundingBox()
      const x = r.x + r.width / 2, y = r.y + r.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      return { x, y }
    }
    const scroll = () => page.evaluate(() => [
      view.dom.querySelector(".cm-lp-table").scrollLeft, view.scrollDOM.scrollTop,
    ])
    const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const { right } = await setup()
    const { y } = await grab(get(".cm-lp-column-handle").nth(1))
    await page.mouse.move(right - 2, y, { steps: 4 })
    await page.waitForFunction(() => view.dom.querySelector(".cm-lp-table").scrollLeft > 250)
    await page.mouse.up()
    await frames()
    assert.ok((await scroll())[0] > 240)
    const col = await current()
    assert.equal(col[2], "HeaderC1")
    assert.ok(col[1] > 5)
    assert.equal(await count(), 32)
    assert.equal(await get(".cm-lp-table-drop").count(), 0)
    await checkUndo(doc)

    for (const cancel of [true, false]) {
      const { bottom } = await setup()
      const { x } = await grab(get(".cm-lp-row-handle").nth(1))
      await page.mouse.move(x, bottom - 2, { steps: 4 })
      await page.waitForFunction(() => view.scrollDOM.scrollTop > 240)
      if (cancel) await press("Escape")
      await page.mouse.up()
      await frames()
      assert.equal(await get(".cm-lp-moving, .cm-lp-table-drop").count(), 0)
      const position = await scroll()
      await frames()
      assert.deepEqual(await scroll(), position)
      if (cancel) {
        assert.equal(await read(), doc)
      } else {
        const row = await current()
        assert.ok(row[0] > 12)
        assert.equal(row[2], "R1C0")
        assert.equal(await count(), 16)
        const dest = await cell(row[0],0).boundingBox()
        assert.ok(dest.y < bottom && dest.y + dest.height > bottom - 340)
        await checkUndo(doc)
      }
    }

    const edge = await setup()
    const down = await grab(cell(1,1))
    await page.mouse.move(down.x, edge.bottom + 15, { steps: 5 })
    await page.waitForFunction(() => view.scrollDOM.scrollTop > 200)
    await page.mouse.up()
    await frames()
    assert.ok((await scroll())[1] > 190)
    assert.equal((await current())[0], 1)
    assert.ok(await count() >= 9)
    assert.equal(await read(), doc)
  })

  await t.test("dragging below the table ignores floating action controls when restoring the caret", async () => {
    const doc = "intro\n\n| Name    | Qty |  Ref  |\n| :------ | --: | :---: |\n| Banana  |   2 | City  |\n| Apricot |  10 | Milan |\n\nlast line"
    await mount("", doc)
    const start = await cell(1,2).boundingBox()
    const end = await get(".cm-line").last().boundingBox()
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + 30, end.y + end.height / 2, { steps: 6 })
    await page.mouse.up()
    assert.equal(await count(), 6)
    assert.deepEqual(await current(), [1,2,"City",4,4,true])
    assert.equal(await read(), doc)
  })

  await t.test("a first drag uses ordered offsets in a ragged grid and directed offsets in aligned cells", async () => {
    for (const [doc, aligned] of [
      ["here\n\n| Name | Info |\n| ---- | ---- |\n| Foo  | Bar  |\n\nend", true],
      ["here\n\n| Name | Info |\n| ---- | ---- |\n| Foo | Bar |\n\nend", false],
    ]) for (const reverse of [false, true]) {
      await mount("", doc)
      const r = await cell(0,0).boundingBox()
      await page.mouse.move(r.x + (reverse ? 45 : 10), r.y + 13)
      await page.mouse.down()
      await page.mouse.move(r.x + (reverse ? 10 : 43), r.y + 13, { steps: 10 })
      await page.mouse.up()
      assert.deepEqual((await current()).slice(3,5), aligned && !reverse ? [3,0] : [0,3])
      assert.equal(await read(), doc)
    }
  })

  await t.test("a host change filter can reject a cell edit without leaving the cell out of sync", async () => {
    await mount("filtered")
    await cell(1,1).click()
    await press("End")
    await page.keyboard.type("!")
    assert.equal(await read(), original)
    assert.deepEqual(await current(), [1,1,"2",1,1,true])
    await page.keyboard.type("a")
    assert.equal(await read(), original.replace("| 2 |", "| 2a |"))
    await checkUndo()
  })

  await t.test("a drag keeps the active cell while plain paste leaves a settled rectangle untouched", async () => {
    await mount()
    await drag(cell(1,1), cell(2,2))
    assert.equal(await count(), 4)
    assert.deepEqual(await current(), [1,1,"2",0,1,true])
    await page.waitForFunction(() => cellLocked())
    await page.evaluate(() => clip("paste", { "text/plain": "a\tb\nc\td" }))
    assert.equal(await read(), original)
    await page.evaluate(() => clip("paste", { "obsidian/table":JSON.stringify({rows:[["a","b"],["c","d"]],alignment:[null,null]}) }))
    assert.match(await read(), /\| a \| b \|\n\| A \| c \| d \|/)
    assert.equal(await count(), 4)
    await checkUndo()
    await mount()
    const { x, y } = await cell(0,0).boundingBox()
    await page.mouse.move(x + 45, y + 10)
    await page.mouse.down()
    await page.mouse.move(x + 10, y + 10, { steps: 6 })
    await page.mouse.up()
    assert.deepEqual((await current()).slice(0,4), [0,0,"Name",0])
    assert.ok((await current())[4] > 1)
    assert.equal(await read(), original)
  })

  await t.test("inline editing shares parent history, leaves unknown text untouched and restores Source offsets", async () => {
    await mount()
    await cell(1,1).click()
    await press("ControlOrMeta+a ControlOrMeta+b")
    assert.equal(await read(), original.replace(" 2 ", " **2** "))
    await press("ControlOrMeta+z")
    assert.equal(await read(), original)
    await press("ControlOrMeta+Shift+z")
    assert.equal(await read(), original.replace(" 2 ", " **2** "))
    await cell(2,1).click()
    await press("ControlOrMeta+a")
    await page.keyboard.type("[[Other|Alias]]")
    const expected = original.replace(" 2 ", " **2** ").replace(" 10 ", " [[Other\\|Alias]] ")
    assert.equal(await read(), expected)
    await page.evaluate(() => mode("source"))
    assert.equal(await get(".cm-lp-table").count(), 0)
    assert.equal(await page.evaluate(() => parentSelection().head), expected.indexOf("Alias]]") + 7)
    assert.equal(await read(), expected)
  })
  await t.test("each cell sets its own writing direction and editor boundaries", async () => {
    const doc = "Header\n\n| A | B | C |\n| --- | :--- | ---: |\n| مرحبا | مرحبا | hello |\n\nEnd"
    await mount("", doc)
    assert.deepEqual(await get("td").evaluateAll(nodes => nodes.map(el => [el.dir, getComputedStyle(el).textAlign])),
      [["rtl", "start"], ["rtl", "start"], ["ltr", "end"]])
    await cell(1, 0).click()
    await press("End ArrowLeft")
    assert.deepEqual(await current(), [1, 1, "مرحبا", 0, 0, true])
    await press("Shift+ArrowLeft")
    assert.deepEqual(await current(), [1, 1, "مرحبا", 0, 1, true])
    await press("End ArrowLeft")
    assert.deepEqual(await current(), [1, 2, "hello", 5, 5, true])
    await press("Home ArrowLeft")
    assert.deepEqual(await current(), [1, 1, "مرحبا", 0, 0, true])
    assert.equal(await read(), doc)
  })
  await t.test("IME updates keep a cell mounted and undo expanded brackets with their text", async () => {
    const session = await page.context().newCDPSession(page)
    await mount()
    await cell(1, 1).click()
    await press("End")
    const before = (await current())[2]
    for (const [text, part] of [["【", "【"], ["【", "[["], ["漢", "[[漢"], ["】", "[[漢】"], ["】", "[[漢]]"]]) {
      await session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
      await session.send("Input.insertText", { text })
      const expected = before + part
      await page.waitForFunction(text => cell()?.[2] === text, expected)
      assert.deepEqual(await current(), [1, 1, expected, expected.length, expected.length, true])
    }
    await press("ControlOrMeta+z")
    assert.equal(await read(), original)
    await session.detach()
  })

  assert.deepEqual(errors, [])
})
