import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "playwright-core"

test("Document context menu in Chrome", async t => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { EditorView } from "@codemirror/view"
      import { EditorSelection, EditorState } from "@codemirror/state"
      import { folding } from "pickaxe-md/folding"
      import { core, setPreviewMode } from "pickaxe-md/core"
      import { createTables, insertTable } from "pickaxe-md/tables"
      import { footnotes, insertFootnote } from "pickaxe-md/footnotes"
      import { internalLinks } from "pickaxe-md/internal"
      import { images } from "pickaxe-md/images"
      import { htmlBlocks } from "pickaxe-md/html"
      import { callouts, insertCallout } from "pickaxe-md/callouts"
      import { editorMenu, runEditorCommand } from "pickaxe-md/context-menu"
      import { undo } from "@codemirror/commands"
      const insert = {callout:insertCallout, table:insertTable, footnote:insertFootnote}
      window.mount = (doc, kind) => {
        window.view?.destroy()
        window.events = []
        const options = kind === "host" ? {
          menuItems(items, ctx) {
            return [items.find(i => i.id === "format") ?? items[0], {id:"host", label:ctx.text, run:()=>ctx.run("quote")}]
          },
          onContextMenu(event, ctx, items) {
            events.push([event.defaultPrevented, ctx.kind, ctx.trigger, ctx.text, items.map(i => i.id)])
            window.context = ctx
            window.anchor = [event.clientX, event.clientY]
            window.invoke = items[1].run
          }
        } : {}
        const tables = createTables({contextMenu:kind!=="native", ...kind === "imageHost" && {
          menuItems(items, ctx) {
            if (ctx.target?.kind === "image") return [...items,{id:"custom",label:"Custom",run:()=>ctx.run("resetImageSize")}]
            return items
          },
          onContextMenu(event, ctx, items) {
            window.context = ctx
            window.invoke = items.find(item=>item.id==="custom")?.run
            events.push([ctx.kind,ctx.target,items.map(i=>i.id)])
          }
        }})
        const image = images(()=>"data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="blue"/></svg>'))
        window.view = new EditorView({ parent: document.body, doc,
          extensions:[core({features:[tables,footnotes,image, internalLinks({open:ref=>events.push(ref.path)})],
            onOpenLink:url=>events.push(url)}),callouts,kind==="fold"?folding:[],kind==="html"?htmlBlocks(()=>true):[],
            editorMenu({...options, insert:kind==="bare"?undefined:insert}),EditorState.readOnly.of(kind==="locked")] })
        view.focus()
      }
      window.embedded = (root, parent, doc, events) => {
        window.view?.destroy()
        const options = {menuItems: (items, ctx) => [
          {id:"host", label:"Host", children:[{id:"inner", label:"Custom", run() {
            events.push(ctx.kind)
            if (ctx.kind === "editor") ctx.run("bold")
            else ctx.updateCells(text => text+"!")
          }}]},
          ...items,
        ]}
        window.view = new EditorView({root,parent,doc,
          extensions:[core({features:[createTables(options)]}),editorMenu(options)]})
        view.focus()
      }
      window.select = (...ranges) => view.dispatch({selection:EditorSelection.create(ranges.map(([a,b=a])=>EditorSelection.range(a,b)),ranges.length-1)})
      window.run = cmd => cmd === "undo" ? undo(view) : runEditorCommand(view,cmd,insert)
      window.source = () => view.dispatch({effects:setPreviewMode.of("source")})
      window.snapshot = () => [view.state.sliceDoc(), ...view.state.selection.ranges.map(r=>[r.anchor,r.head])]
    ` }, bundle: true, write: false,
  })
  const browser = await chromium.launch({ channel: "chrome", headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 720, height: 780 } })
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  page.on("console", e => { if (e.type() === "error") errors.push(e.text()) })
  page.setDefaultTimeout(2000)
  await page.setContent("<!doctype html><body></body>")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const mount = (doc, kind) => page.evaluate(([doc, kind]) => mount(doc, kind), [doc, kind])
  const select = (...ranges) => page.evaluate(ranges => select(...ranges), ranges)
  const read = () => page.evaluate(() => snapshot())
  const run = name => page.evaluate(name => run(name), name)
  const key = page.keyboard
  const menu = page.locator(".cm-lp-editor-menu")
  const item = id => menu.locator('[data-action="' + id + '"]')
  const right = async at => {
    const { left, top, bottom } = await page.evaluate(at => view.coordsAtPos(at), at)
    await page.mouse.click(left + 1, (top + bottom) / 2, { button: "right" })
  }

  await t.test("host-rendered keyboard menus receive the cursor coordinates in the editor viewport", async () => {
    await mount("one\ntwo\nthree", "host")
    await select([10])
    await key.press("Shift+F10")
    const [dx,dy] = await page.evaluate(() => {
      const cursor = view.coordsAtPos(10)
      return [anchor[0]-cursor.left,anchor[1]-cursor.bottom]
    })
    assert.ok(Math.abs(dx)<1 && Math.abs(dy)<1)
  })

  await t.test("nested host menu actions work in shadow roots and same-origin frames", async () => {
    const doc = "plain\n\n| A | B |\n| --- | --- |\n| one | two |\n\nend"
    for (const kind of ["open","closed","nested","iframe"]) {
      await page.evaluate(async ([kind,doc]) => {
        const frame = kind === "iframe"
        const host = document.body.appendChild(document.createElement(frame ? "iframe" : "section"))
        host.id = "editor-host"
        host.style.cssText = "width:640px;height:340px;border:none"
        let root = frame ? host.contentDocument : host.attachShadow({mode:kind === "nested" ? "closed" : kind})
        if (kind === "nested") root = root.appendChild(document.createElement("section")).attachShadow({mode:"closed"})
        const parent = (frame ? root.body : root).appendChild(document.createElement("article"))
        window.events = []
        embedded(root, parent, doc, events)
        window.point = selector => {
          const r = view.dom.querySelector(selector).getBoundingClientRect(), h = host.getBoundingClientRect()
          return [r.left + 12 + (frame ? h.left : 0), r.top + r.height/2 + (frame ? h.top : 0)]
        }
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      },[kind,doc])
      const pick = async (selector,button="left") => page.mouse.click(...await page.evaluate(s=>point(s),selector),{button})
      const menus = () => page.evaluate(() => view.dom.querySelectorAll(".cm-lp-menu").length)
      await key.press("Shift+F10")
      await key.press("ArrowRight")
      assert.equal(await menus(),2,kind)
      await key.press("Enter")
      assert.ok((await read())[0].startsWith("**plain**"),kind)
      await pick("td","right")
      await pick('[data-action="host"]')
      assert.equal(await menus(),2,kind)
      await pick('[data-action="inner"]')
      assert.equal(await menus(),0,kind)
      assert.deepEqual(await page.evaluate(() => events),["editor","cell"])
      assert.equal((await read())[0],doc.replace("plain","**plain**").replace("one","one!"))
      await pick("td","right")
      assert.equal(await menus(),1,kind)
      await page.mouse.click(700,630)
      assert.equal(await menus(),0,kind)
      await page.evaluate(() => {
        view.destroy()
        window.view = undefined
        document.querySelector("#editor-host").remove()
      })
    }
  })

  await t.test("keyboard menus report the styles to the left of the caret and across reversed selections", async () => {
    const checked = async command => {
      await key.press("Shift+F10")
      for (const id of command.split("/")) await item(id).hover()
      const marked = await menu.locator('[aria-checked="true"]').evaluateAll(list => list.map(el=>el.dataset.action))
      for (let depth = 0; depth < 3 && await menu.count(); depth++) await key.press("Escape")
      assert.equal(await menu.count(), 0)
      return marked
    }
    await mount("## ***both*** and more")
    await select([7])
    assert.deepEqual(await checked("format"), ["bold","italic"])
    assert.deepEqual(await checked("paragraph"), ["heading2"])
    await select([6])
    assert.deepEqual(await checked("format"), [])
    await select([13,3])
    assert.deepEqual(await checked("format"), ["bold","italic"])
    await select([22,3])
    assert.deepEqual(await checked("format"), [])
    await mount("==🟨Yellow==\n==🟢green==")
    await select([5])
    assert.deepEqual(await checked("format/highlight"), ["highlightYellow"])
    await select([0,24])
    assert.deepEqual(await checked("format/highlight"), ["highlightGreen"])
    await mount("## Second\n### Third")
    await select([0,13])
    assert.deepEqual(await checked("paragraph"), [])
    await mount("ordinary")
    assert.deepEqual(await checked("paragraph"), ["body"])
    const raw = "**before <em>**literal**</em> after**"
    await mount(raw, "html")
    await select([raw.indexOf("literal") + 1])
    assert.deepEqual(await checked("format"), [])
    await select([raw.indexOf("after") + 1])
    assert.deepEqual(await checked("format"), ["bold"])
    await select([raw.indexOf("after") + 1, raw.indexOf("before")])
    assert.deepEqual(await checked("format"), [])
    await mount("==a <!-- comment --> b==", "html")
    await select([9])
    assert.deepEqual(await checked("format"), ["comment"])
  })

  await t.test("format commands respect literal HTML and the boundaries of adjacent Markdown", async () => {
    for (const tag of ["b","kbd","unlisted"]) {
      const raw = "<" + tag + ">**literal** %%keep%% ==color==</" + tag + ">"
      const doc = "x\n\n**before** " + raw + " *after*"
      await mount(doc, "html")
      await select([doc.length, 3])
      await run("clearFormatting")
      assert.equal((await read())[0], "x\n\nbefore " + raw + " after")
      await run("undo")
      assert.equal((await read())[0], doc)
      await page.evaluate(() => source())
      await run("clearFormatting")
      assert.equal((await read())[0], "x\n\nbefore " + raw + " after")
    }
    const raw = "**a <!-- xyz --> b**"
    await mount(raw, "html")
    await select([0,8])
    await run("comment")
    assert.equal((await read())[0], "%%**a <!-- xyz -->%% b**")
    await run("undo")
    await select([8])
    await run("comment")
    assert.equal((await read())[0], raw)
    await mount("**a <i>hi</i> b**", "html")
    await select([3])
    await run("bold")
    assert.equal((await read())[0], "a <i>hi</i> b**")
    const first = "**a <i>x</i>", text = first + " b**"
    for (const [tail, expected] of [[" b**","** b**"], [" *b*"," ***b***"]]) {
      await mount(first + tail, "html")
      await select([first.length, first.length + 1])
      await run("bold")
      assert.deepEqual(await read(), [first + expected, [first.length + 3, first.length + 3]])
    }
    for (const range of [[text.length - 3, text.length - 1],[text.length - 1, text.length - 3]]) {
      await mount(text, "html")
      await select(range)
      await run("bold")
      const [after, [a,b]] = await read()
      assert.equal(after, first + " b")
      assert.ok(Math.max(a, b) <= after.length)
      await run("undo")
      assert.deepEqual(await read(), [text, range])
    }
  })

  await t.test("image commands copy pixels, preserve nearby selections, reset only the size and undo", async () => {
    const raw = '![Alt|200x100](path.png "title")'
    const doc = "Start " + raw + " end"
    const image = page.locator(".cm-lp-image img")
    await mount(doc)
    await select([0,5])
    // Use a local clipboard double. Check the bytes produced by Chrome's
    // real canvas without reading or overwriting the user's clipboard.
    await page.evaluate(() => {
      Object.defineProperty(navigator,"clipboard",{configurable:true, value:{
        async write([item]) {
          const png = await item.getType("image/png")
          events.push([png.type,...new Uint8Array(await png.slice(0,4).arrayBuffer())])
        }
      }})
      window.nativeItem = window.ClipboardItem
      if (!window.ClipboardItem) window.ClipboardItem = class {
        constructor(data) { this.getType = type => data[type] }
      }
    })
    await image.click({button:"right"})
    assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), ["Copy image", "Remove image", "Reset size"])
    await item("copyImage").click()
    await page.waitForFunction(()=>events.length>0)
    assert.deepEqual(await page.evaluate(()=>events), [["image/png",137,80,78,71]])
    await page.evaluate(()=>{delete navigator.clipboard; window.ClipboardItem=window.nativeItem})
    assert.deepEqual(await read(),[doc,[0,5]])
    await image.click({button:"right"})
    await item("resetImageSize").click()
    assert.deepEqual(await read(),[doc.replace("|200x100",""),[0,5]])
    await image.click({button:"right"})
    assert.equal(await item("resetImageSize").isDisabled(),true)
    await key.press("Escape")
    assert.equal(await run("undo"),true)
    assert.deepEqual(await read(), [doc,[0,5]])
    await select([doc.length])
    await image.click({button:"right"})
    await item("removeImage").click()
    assert.deepEqual(await read(), ["Start  end",[10,10]])
    assert.equal(await run("undo"),true)
    assert.deepEqual(await read(), [doc,[doc.length,doc.length]])
    await image.click()
    await key.press("Shift+F10")
    await item("removeImage").click()
    assert.deepEqual(await read(), ["Start  end",[6,6]])
  })

  await t.test("image menus on wiki embeds expose the exact Markdown range and reject stale edits", async () => {
    const raw = "![[a.png|Alias|160]]"
    const doc = "a " + raw + " b"
    await mount(doc,"host")
    const image = page.locator(".cm-lp-image img")
    await image.click({button:"right"})
    assert.deepEqual(await page.evaluate(()=>context.target), {
      kind:"image",from:2,to:raw.length+2,value:"a.png",width:160,height:undefined,
    })
    assert.equal(await page.evaluate(()=>context.run("resetImageSize")), true)
    assert.equal((await read())[0], doc.replace("|160",""))
    assert.equal(await page.evaluate(()=>context.run("removeImage")),false)
    await run("undo")
    await image.click()
    assert.equal(await run("resetImageSize"),true)
    assert.equal((await read())[0], doc.replace("|160",""))
  })

  await t.test("static images keep table commands, active images use the cell menu and parent history", async () => {
    const doc = "Start\n\n| A | B |\n|---|---|\n| first | ![160](path.png) |\n\nEnd"
    await mount(doc)
    const grid = page.locator(".cm-lp-table-menu")
    await page.locator(".cm-lp-cell-image").click({button:"right"})
    assert.equal(await grid.locator('[data-action="row"]').count(),1)
    await key.press("Escape")
    await page.locator("td").first().click()
    await key.press("Tab")
    await page.locator(".cm-lp-image img").click({button:"right"})
    assert.deepEqual(await grid.getByRole("menuitem").allTextContents(),["Copy image","Remove image","Reset size"])
    await grid.locator('[data-action="resetImageSize"]').click()
    assert.equal((await read())[0], doc.replace("[160]","[]"))
    assert.equal(await run("undo"),true)
    assert.equal((await read())[0],doc)
  })

  await t.test("a host table popup can restore a blurred cell and dispatch a custom image command once", async () => {
    const raw = "![[a.png|160]]"
    const doc = "Start\n\n| A | B |\n|---|---|\n| first | before<br>![[a.png\\|160]] |\n\nEnd"
    await mount(doc,"imageHost")
    await page.locator("td").first().click()
    await key.press("Tab")
    await page.locator(".cm-lp-image img").click({button:"right"})
    assert.deepEqual(await page.evaluate(()=>events), [["text",
      {kind:"image",from:7,to:7+raw.length,value:"a.png",width:160,height:undefined},
      ["copyImage","removeImage","resetImageSize","custom"]]])
    await page.evaluate(()=>{const input=document.body.appendChild(document.createElement("input"));input.focus();input.remove()})
    await page.locator(".cm-lp-cell-editor").waitFor({state:"detached"})
    await page.evaluate(()=>invoke())
    assert.equal((await read())[0],doc.replace("\\|160",""))
    await page.evaluate(()=>context.run("removeImage"))
    assert.equal((await read())[0],doc.replace("\\|160",""))
    assert.equal(await run("undo"),true)
    assert.equal((await read())[0],doc)
  })

  await t.test("Edit link also selects the destination of raw image Markdown and wiki embeds", async () => {
    for (const [raw, text] of [
      ['![alt|333](dir/pic.png "Title")', 'dir/pic.png "Title"'],
      ["![[foo.png|123]]", "foo.png|123"],
      ["![Alt](https://test.dev/pic.png)", "https://test.dev/pic.png"],
    ]) {
      await mount(raw)
      await page.evaluate(()=>source())
      await right(3)
      await item("editLink").click()
      const start = raw.indexOf(text)
      assert.deepEqual(await read(),[raw,[start,start+text.length]])
    }
  })

  await t.test("right-click link and tag commands select their editable text in both modes", async () => {
    const samples = [
      ['[Example](https://site.test/a "Title")', "Example", 'https://site.test/a "Title"', "https://site.test/a"],
      ["[[Note#Heading|Display]]", "Display", "Note#Heading|Display", "Note"],
      ["[Alias](A%20note.md)", "Alias", "A%20note.md", "A note.md"],
      ["<https://example.com>", "example", "https://example.com", "https://example.com"],
      ["#cats/black", "cats", "cats/black"],
    ]
    for (const [source, label, selection, destination] of samples) for (const raw of [false, true]) {
      const doc = "x\n\n" + source + " end"
      const index = doc.indexOf(label) + 2
      await mount(doc)
      if (raw) await page.evaluate(() => source())
      await right(index)
      assert.equal(await item("format").count(), 0)
      if (destination) {
        await item("openLink").click()
        assert.deepEqual(await page.evaluate(() => events), [destination])
        await right(index)
      }
      await item(destination ? "editLink" : "editTag").click()
      const from = doc.indexOf(selection)
      assert.deepEqual(await read(), [doc,[from, from + selection.length]])
    }
  })

  await t.test("copy a resolved URL, skip multiline link insertion and delete an unshared footnote in one step", async () => {
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard",
      {configurable:true, value:{writeText:async text => window.copied=text}}))
    try {
      const doc = "x\n\n[one][id]\n\n[id]: https://example.net"
      await mount(doc)
      await right(5)
      await item("copyUrl").click()
      assert.equal(await page.evaluate(() => copied), "https://example.net/")
      assert.equal((await read())[0], doc)
      await select([0,8])
      await right(0)
      assert.equal(await item("link").isDisabled(), true)
      assert.equal(await item("externalLink").isDisabled(), true)
      await key.press("Escape")
    } finally { await page.evaluate(() => delete navigator.clipboard) }
    const note = "Intro[^a].\n\n[^a]: Keep **formatting**\n    continuation\n\n{{unknown}}"
    await mount(note)
    await select([7])
    await key.press("Shift+F10")
    await item("deleteFootnote").click()
    assert.equal((await read())[0], "Intro.\n\n\n{{unknown}}")
    await run("undo")
    assert.equal((await read())[0], note)
    await mount(note.replace("Intro", "Intro[^a]"))
    await select([7])
    await key.press("Shift+F10")
    assert.equal(await item("deleteFootnote").count(), 0)
    await key.press("Escape")
  })

  await t.test("a bracketed label leaves the adjacent footnote editable and independently actionable", async () => {
    const doc = "x\n\n[Term][^note]\n\n[^note]: definition\n\nend"
    await mount(doc)
    const ref = page.locator('[data-lp-note="note"]:not([data-definition])')
    assert.equal(await ref.textContent(), "[^note]")
    assert.equal(await ref.locator("..").textContent(), "Term[^note]")
    await ref.click({ modifiers: ["ControlOrMeta"] })
    assert.deepEqual(await read(), [doc,[18,18]])
    await select([11])
    await key.press("Shift+F10")
    await item("deleteFootnote").click()
    assert.equal((await read())[0], "x\n\n[Term]\n\n\nend")
    await run("undo")
    assert.equal((await read())[0], doc)
  })

  await t.test("right clicks on rendered callout content keep the outer menu, including static cells", async () => {
    const doc = "x\n\n> [!info] Test\n> - [ ] check\n>\n> | A | B |\n> |---|---|\n> | 1 | 2 |\n\ny"
    await mount(doc)
    for (const selector of ["input", "th", "td"]) {
      await page.locator(".cm-lp-callout-box " + selector).first().click({ button: "right" })
      assert.equal(await item("edit").count(), 1)
      assert.equal(await item("calloutType").count(), 1)
      assert.equal(await page.locator(".cm-lp-table-menu").count(), 0)
      await key.press("Escape")
      assert.deepEqual(await read(), [doc, [0,0]])
    }
    await mount(doc, "host")
    await page.locator("td").last().click({ button: "right" })
    assert.deepEqual(await page.evaluate(() => context.target), {
      kind:"callout", value:"info", from:3, to:doc.indexOf("\n\ny"),
    })
  })

  await t.test("the footnote section routes right clicks to the parent callout", async () => {
    const doc = "x\n\n> [!info]+ Heading\n> Content ^[inline note]\n\ny"
    await mount(doc)
    await page.locator(".cm-lp-callout-notes li").click({ button: "right" })
    await item("calloutType").hover()
    await item("callout-warning").click()
    assert.deepEqual(await read(), [doc.replace("!info", "!warning"), [0,0]])
    await run("undo")
    assert.equal((await read())[0], doc)
  })

  await t.test("a callout context click changes the outer type without losing metadata, content or selection", async () => {
    const doc = "x\n\n> [!info|a b]+ Title\n> Body\n> > [!tip]- Nested\n> > inner\n\ny"
    const box = page.locator(".cm-lp-callout-box")
    const open = async () => {
      await box.last().getByText("Nested", { exact: false }).first().click({ button: "right" })
      await item("calloutType").hover()
    }
    await mount(doc)
    assert.equal(await box.first().getAttribute("data-callout-metadata"), "a b")
    await open()
    await item("callout-warning").click()
    assert.deepEqual(await read(), [doc.replace("!info", "!warning"), [0,0]])
    assert.equal(await run("undo"), true)
    assert.deepEqual(await read(), [doc, [0,0]])
    await open()
    await item("none").click()
    assert.deepEqual(await read(), ["x\n\nBody\n> [!tip]- Nested\n> inner\n\ny", [0,0]])
    assert.equal(await run("undo"), true)
    assert.deepEqual(await read(), [doc, [0,0]])
    await box.first().getByText("Body").click({ button: "right" })
    await item("edit").click()
    assert.deepEqual(await read(), [doc,[doc.indexOf("\n\ny"),3]])
  })

  await t.test("callout type suggestions support keyboard, custom types, dismissal and stale edits", async () => {
    const doc = "x\n\n> [!info] Title\n> Body"
    const box = page.locator(".cm-lp-callout-box")
    const prompt = page.locator(".cm-lp-type-prompt input")
    const open = async () => {
      await box.getByText("Title", {exact:false}).first().click({button:"right"})
      await item("calloutType").hover()
      assert.equal(await item("callout-info").getAttribute("aria-checked"), "true")
      await item("other").click()
      await prompt.waitFor()
    }
    await mount(doc)
    await open()
    await key.press("Escape")
    assert.equal(await prompt.count(), 0)
    await open()
    await key.type("warn")
    await key.press("Enter")
    assert.deepEqual(await read(), [doc.replace("!info", "!warning"),[0,0]])
    await run("undo")
    await open()
    await prompt.fill("My Custom")
    await key.press("Enter")
    assert.equal(await box.getAttribute("data-callout"), "my-custom")
    assert.deepEqual(await read(), [doc.replace("!info", "!My Custom"),[0,0]])
    await run("undo")
    await open()
    await page.evaluate(() => view.dispatch({changes:{from:0,insert:"!"}}))
    assert.equal(await prompt.count(), 0)
    assert.equal((await read())[0], "!" + doc)
    await mount("x\n\n> [!Мой Блок]-\n> body")
    assert.equal(await box.getAttribute("data-callout"), "мой-блок")
    assert.equal(await box.locator(".cm-lp-callout-icon").innerText(), "Мой блок")
    await mount("x\n\n> [!note]Title\n> body")
    assert.equal(await box.count(), 0)
  })

  await t.test("right click retains a reversed range and formats it with nested items", async () => {
    await mount("one word end")
    await select([8, 4])
    await right(6)
    assert.deepEqual(await read(), ["one word end", [8, 4]])
    await item("format").hover()
    await item("highlight").hover()
    await item("highlightGreen").click()
    assert.deepEqual(await read(), ["one ==🟢word== end", [12, 8]])
    assert.ok(await run("undo"))
    assert.deepEqual(await read(), ["one word end", [8, 4]])
    await right(2)
    assert.deepEqual(await read(), ["one word end", [2, 2]])
    await item("paragraph").hover()
    await item("heading2").click()
    assert.deepEqual(await read(), ["## one word end", [5, 5]])
    assert.equal(await menu.count(), 0)
  })

  await t.test("pointer menus keep the caret active for typing, Escape and submenu keys", async () => {
    await mount("one word end")
    await select([8,4])
    await right(6)
    assert.ok(await page.evaluate(() => view.hasFocus))
    await key.press("ArrowDown")
    await key.press("ArrowDown")
    await key.press("ArrowDown")
    await key.press("ArrowRight")
    for (const id of ["format","bold"]) assert.equal(await item(id).getAttribute("data-current"), "")
    await key.press("Enter")
    assert.deepEqual(await read(), ["one **word** end", [10,6]])
    assert.ok(await run("undo"))
    await right(6)
    await item("format").hover()
    await item("bold").hover()
    assert.ok(await page.evaluate(() => view.hasFocus))
    await key.type("z")
    assert.deepEqual(await read(), ["one z end", [5,5]])
    assert.equal(await menu.count(), 0)
    assert.ok(await run("undo"))
    await right(6)
    await key.press("Escape")
    assert.deepEqual(await read(), ["one word end", [4,4]])
    await right(6)
    await key.press("Shift+ArrowLeft")
    assert.deepEqual(await read(), ["one word end", [6,5]])
    await key.press("Escape")
  })

  await t.test("right clicks on folding controls preserve source offsets and focus", async () => {
    const doc = "intro\n\n# Section\nbody\n# Next"
    await mount(doc,"fold")
    const arrow = page.locator(".cm-lp-fold").first(), dots = page.locator(".cm-lp-ellipsis")
    await select([4,1])
    await arrow.click({button:"right"})
    assert.equal(await item("link").count(), 1)
    assert.deepEqual(await read(), [doc,[4,1]])
    await key.press("Escape")
    await arrow.click()
    await dots.click({button:"right"})
    assert.equal(await item("link").count(), 1)
    assert.deepEqual(await read(), [doc,[1,1]])
    await key.press("Escape")
    await page.evaluate(() => document.body.appendChild(document.createElement("input")).focus())
    await arrow.click({button:"right"})
    assert.equal(await item("link").count(), 1)
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "INPUT")
    await key.press("Escape")
    assert.equal(await menu.count(), 0)
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "INPUT")
    await dots.click({button:"right"})
    assert.ok(await page.evaluate(() => view.hasFocus))
    assert.equal(await dots.count(), 1)
    await key.press("Escape")
    await page.locator("body > input").evaluate(el=>el.remove())
  })

  await t.test("keyboard focus returns to the editor and optional inserts are independent", async () => {
    await mount("one", "bare")
    await select([1])
    await key.press("Shift+F10")
    assert.equal(await item("link").evaluate(button => button.matches(":focus")), true)
    await key.press("ArrowDown")
    await key.press("ArrowDown")
    await key.press("ArrowRight")
    assert.equal(await item("bold").evaluate(button => button.matches(":focus")), true)
    await key.press("Escape")
    assert.equal(await menu.count(), 1)
    await item("insert").hover()
    assert.equal(await item("table").count(), 0)
    await item("codeBlock").click()
    assert.deepEqual(await read(), ["```\none\n```", [5, 5]])
    assert.ok(await page.evaluate(() => view.hasFocus))
    await key.press("Shift+F10")
    await key.press("Escape")
    assert.equal(await menu.count(), 0)
    assert.ok(await page.evaluate(() => view.hasFocus))
  })

  await t.test("table menu precedence, header focus, Source and read-only", async () => {
    await mount("Before\n\n")
    await select([8])
    await key.press("Shift+F10")
    await item("insert").hover()
    await item("table").click()
    const first = page.locator(".cm-lp-table th").first()
    await first.locator(".cm-content:focus").waitFor()
    await key.type("Name")
    assert.match((await read())[0], /Name/)
    await first.click({ button: "right" })
    assert.equal(await menu.count(), 0)
    await page.locator(".cm-lp-table-menu").waitFor()
    await key.press("Escape")
    await mount("| a | b |\n|---|---|\n| c | d |", "native")
    await first.click({ button: "right" })
    assert.equal(await page.locator(".cm-lp-menu").count(), 0)
    await mount("abc")
    await page.evaluate(() => source())
    await right(1)
    await item("link").click()
    assert.deepEqual(await read(), ["a[[]]bc", [3, 3]])
    await mount("abc", "locked")
    await right(1)
    assert.equal(await menu.count(), 0)
    for (const command of ["heading1", "callout", "footnote", "table", "divider", "codeBlock", "bold", "link"])
      assert.equal(await run(command), false)
    assert.equal((await read())[0], "abc")
  })

  await t.test("custom menus can restore targets and ignore outdated commands", async () => {
    await mount("one two", "host")
    await select([0, 3])
    await key.press("Shift+F10")
    assert.deepEqual(await page.evaluate(() => events), [[true, "editor", "keyboard", "one", ["format", "host"]]])
    assert.equal(await menu.count(), 0)
    await select([5])
    assert.equal(await page.evaluate(() => invoke()), true)
    assert.deepEqual(await read(), ["> one two", [2, 5]])
    assert.equal(await page.evaluate(() => context.run("bulletList")), false)
    await right(7)
    assert.equal(await page.evaluate(() => events[1][2]), "pointer")
    await key.type("a")
    assert.equal(await page.evaluate(() => invoke()), false)
  })

  await t.test("paragraphs, inserts and links preserve unrelated Markdown in one undo step", async () => {
    for (const [command, original, range, result, after] of [
      ["taskList", "> te{{x}}", [4], "> - [ ] te{{x}}", [10]],
      ["taskList", "- [ ] a\n- [x] b", [0, 15], "- [x] a\n- [x] b"],
      ["orderedList", "4. a\n5. b\n6. c", [8], "4. a\nb\n5. c", [5]],
      ["heading2", "4. a\n5. b\n6. c", [8], "4. a\n## 5. b\n4. c", [11]],
      ["codeBlock", "4. a\n5. b\n6. c", [8], "4. a\n```\n5. b\n```\n4. c", [12]],
      ["codeBlock", "1. a\n1. b\n3. c", [0, 14], "```\n1. a\n1. b\n3. c\n```", [4, 18]],
      ["bulletList", "abc\n42. other", [2], "- abc\n42. other", [4]],
      ["quote", "a\n\nb", [0, 4], "> a\n> \n> b", [2, 10]],
      ["callout", "a\nb", [0, 3], "> [!NOTE]\n> a\n> b", [4, 8]],
      ["footnote", "hello\n\n[^3]: previously", [1, 4], "h[^4]ello\n\n[^3]: previously\n\n[^4]: \n", [5]],
      ["divider", "a{{unknown}}", [1], "a\n\n---\n{{unknown}}", [7]],
      ["externalLink", "hello world", [0, 5], "[hello]() world", [8]],
    ]) {
      await mount(original)
      await select(range)
      assert.ok(await run(command))
      const [text, cursor] = await read()
      assert.equal(text, result, command)
      if (after) assert.deepEqual(cursor, [after[0], after[1] ?? after[0]], command)
      assert.ok(await run("undo"), command)
      assert.equal((await read())[0], original)
    }
    await mount("one\ntwo")
    await select([0, 3], [4, 7])
    assert.ok(await run("link"))
    assert.deepEqual(await read(), ["[[one]]\n[[two]]", [5, 5], [13, 13]])
  })

  await t.test("word commands, task status, deletion and undo use the preset shortcuts", async () => {
    await mount("one word end")
    await select([5])
    await key.press("ControlOrMeta+/")
    assert.deepEqual(await read(), ["one %%word%% end", [6, 10]])
    await key.press("ControlOrMeta+/")
    assert.deepEqual(await read(), ["one word end", [4, 8]])
    await key.press("ControlOrMeta+k")
    assert.deepEqual(await read(), ["one [word]() end", [11, 11]])
    await mount("one\ntwo\nthree")
    await select([5])
    await key.press("ControlOrMeta+l")
    assert.deepEqual(await read(), ["one\n- [ ] two\nthree", [11, 11]])
    await key.press("ControlOrMeta+l")
    assert.deepEqual(await read(), ["one\n- [x] two\nthree", [11, 11]])
    await key.press("ControlOrMeta+d")
    assert.equal((await read())[0], "one\nthree")
    assert.ok(await run("undo"))
    // Consecutive task changes and the adjacent deletion form one history event.
    assert.deepEqual(await read(), ["one\ntwo\nthree", [5, 5]])
  })

  await t.test("formatting boundaries, color changes and clearing only touched tokens", async () => {
    for (const [command, text, before, result, after] of [
      ["italic", "*italic **bold***", [3], "italic **bold**", [2, 2]],
      ["italic", "***a** then*", [9], "**a** then", [8, 8]],
      ["clearFormatting", "==a **b== c**🔴", [0, 13], "a b c🔴", [0, 5]],
      ["clearFormatting", "**==a==🔴**", [0, 11], "a🔴", [0, 3]],
      ["highlight", "===xyz===", [4], "=xyz=", [2, 2]],
      ["highlightGreen", "==a **b== c**", [3], "==🟢a **b== c**", [5, 5]],
      ["highlightGreen", "==🟢**word**==🔴", [8], "**word**🔴", [4, 4]],
      ["highlightGreen", "abc", [0], "==🟢abc==", [0, 0]],
      ["highlightGreen", "==abc==", [3], "==🟢abc==", [5, 5]],
      ["highlightGreen", "==🟢abc==", [5], "abc", [1, 1]],
      ["highlightGreen", "==a b==", [2, 3], "==🟢a== ==b==", [4, 5]],
      ["highlightGreen", "==a b==", [5, 4], "==a== ==🟢b==", [11, 10]],
      ["highlightGreen", "==🟩abc==", [5], "abc", [1, 1]],
      ["highlight", "==🟣abc==", [0], "abc", [0, 0]],
      ["highlight", "a ==🟢hi== b", [0, 12], "==🟢a hi b==", [4, 10]],
      ["highlight", "abc\ndef", [7, 0], "==abc==\n==def==", [13, 2]],
      ["clearFormatting", "**word**", [3, 5], "**word**", [3, 5]],
      ["clearFormatting", "**word**", [2, 6], "word", [0, 4]],
      ["clearFormatting", "# **word**", [0, 10], "word", [0, 4]],
      ["clearFormatting", "[text](url)", [0, 11], "texturl", [0, 7]],
      ["clearFormatting", "*a _in_ b*", [0, 10], "a _in_ b", [0, 8]],
      ["clearFormatting", "***foo** rest*", [0, 1], "foo** rest*", [0, 0]],
      ["clearFormatting", "*italic **bold***", [0, 14], "italic bold", [0, 11]],
      ["clearFormatting", "> [!note] **title**", [6, 8], "**title**", [0, 0]],
      ["clearFormatting", "> ``word``", [0, 10], "``word``", [0, 8]],
      ["comment", "one\ntwo", [0, 7], "%%one\ntwo%%", [2, 9]],
      ["comment", "one %%two%% three", [0, 17], "%%one two three%%", [2, 15]],
      ["comment", "%%foo bar%%", [2], "%%foo%% bar%%", [2, 5]],
      ["comment", "before %%open", [0, 10], "%%before open%%", [2, 10]],
      ["comment", "%%x\n\ny%%", [4], "%%x\n%%%%\ny%%", [6, 6]],
      ["bold", "**hello world**", [1, 4], "hello world", [1, 2]],
      ["bold", "**🟡 hello**", [1, 4], "🟡 hello", [0, 2]],
      ["code", "x \n`code` word", [1, 8], "x \n`code` word", [4, 8]],
      ["italic", "## x   \n*abc*", [5, 11], "## x   \n*abc*", [9, 11]],
      ["code", "x ```js\ntext\n``` y", [0, 9], "`x ``js`\n`text`\n``` y", [1, 11]],
      ["code", "x ```ab\ncd``` y", [8, 11], "x ```ab\ncd`` y", [8, 10]],
      ["code", "x ```ab\ncd\nef``` y", [9], "x ```ab\ncd\nef``` y", [9, 9]],
      ["code", "``code``", [4], "`code`", [3, 3]],
      ["code", "```js\nalert()\n```", [6, 11], "```js\n`alert`()\n```", [7, 12]],
      ["code", "    one\n    two", [0, 15], "    `one`\n    `two`", [5, 18]],
      ["bold", "> [!info] name\n> hi", [0, 19], "> [!info] **name**\n> **hi**", [0, 25]],
    ]) {
      await mount(text)
      await select(before)
      await run(command)
      assert.deepEqual(await read(), [result, after], command + " on " + text)
      if (text !== result) {
        assert.ok(await run("undo"))
        assert.equal((await read())[0], text)
      }
    }
  })

  await t.test("rapid formatting, passing a closing mark, undo and redo keep the caret in the right place", async () => {
    await mount("one word here")
    await select([6])
    await key.press("ControlOrMeta+b")
    assert.deepEqual(await read(), ["one **word** here", [8, 8]])
    await key.press("ControlOrMeta+b")
    assert.deepEqual(await read(), ["one word here", [6, 6]])
    await mount("")
    await key.type("**bold**")
    assert.deepEqual(await read(), ["**bold**", [8, 8]])
    await key.press("ControlOrMeta+z")
    assert.deepEqual(await read(), ["**", [2, 2]])
    await key.press("ControlOrMeta+Shift+z")
    assert.deepEqual(await read(), ["**bold**", [8, 8]])
    await mount("")
    await key.type("(abc)")
    await key.press("ControlOrMeta+z")
    await key.press("ControlOrMeta+Shift+z")
    assert.deepEqual(await read(), ["(abc)", [4, 4]])
    await mount("")
    await key.press("ControlOrMeta+b")
    await key.press("Backspace")
    assert.deepEqual(await read(), ["**", [1, 1]])
  })

  await t.test("multiple selections agree on formatting, preserve ranges and skip blank task lines", async () => {
    await mount("one **two**")
    await select([1], [7])
    await key.press("ControlOrMeta+b")
    assert.deepEqual(await read(), ["**one** **two**", [3, 3], [11, 11]])
    assert.equal(await page.evaluate(() => view.state.selection.mainIndex), 0)
    await key.press("Escape")
    assert.deepEqual(await read(), ["**one** **two**", [3, 3]])
    await mount("one %%two%%")
    await select([1], [7])
    await key.press("ControlOrMeta+/")
    assert.deepEqual(await read(), ["%%one%% %%two%%", [2, 5], [11, 11]])
    await mount("a\n\nb")
    await select([0], [2], [4])
    await key.press("ControlOrMeta+l")
    assert.deepEqual(await read(), ["- [ ] a\n\n- [ ] b", [0, 0], [8, 8], [16, 16]])
    await mount("abc\ndef\nghi\njkl")
    await select([0, 3], [5, 9])
    await key.type("[")
    assert.deepEqual(await read(), ["[abc]\nd[]hi\njkl", [1, 4], [8, 8]])
  })

  assert.deepEqual(errors, [])
})
