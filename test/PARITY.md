# Comparing pickaxe-md with the Obsidian editor

[Roadmap](../ROADMAP.md) · [Integration guide](../README.md)

A useful comparison checks the text after each input, the selection direction, the focused editor and the displayed result. A screenshot cannot tell whether an invisible Markdown delimiter is inside a selection. Two identical tables can also have different source spacing or different active cells.

## Repeatable checks

From the repository root, run `npm ci`, then these commands. The tests use synthetic Markdown and require no vault, account or Obsidian installation.

| Command | Environment | What to inspect |
| --- | --- | --- |
| `npm test` | Node | Parser integration, exact text preservation, module dependencies and individual edits |
| `npm run test:browser` | Google Chrome | Actual keystrokes, pointer gestures, clipboard formats, menus, focus, layouts, Source, undo and redo |
| `npm run test:parity` | Google Chrome on macOS | Reference key sequences, with Markdown, anchor and head checked after each key |
| `npm pack` followed by `node scripts/check-package.mjs` | Clean consumer | Install the local archive, compile a strict TypeScript consumer, and import the emitted ESM entry points |

The [navigation runner](parity.mjs) uses 192 [navigation samples](fixtures/Navigation.json) and 40 [wrapped samples](fixtures/Wrapped.json). The reference comes from Obsidian 1.15.1 on macOS. Positions are UTF-16 offsets. Shift keeps the initial anchor. A Live Preview trace can inherit its Source trace. An ordinary horizontal trace can use one code unit per step when every recorded position followed that rule. A sample with `language: false` uses a plain code fence without a language provider.

| Recorded checks | Live Preview | Source |
| --- | ---: | ---: |
| Navigation | 38,789 | 40,347 |
| Wrapped, 320 px writing area | 1,576 | 1,548 |

Fourteen additional Home, End and arrow checks cover soft wraps beside hidden markers and repeated formatted spans in mixed-direction lines. The runner checks **82,274 steps** in total. It skips these platform-specific fixtures on other operating systems.

## Manual comparison

Use the default theme and a 16 px editor font. Match the available text width and compare positions relative to the first content line. Reset the note and its selection before each independent action. The demo keeps a separate local draft for each fixture.

- [Compare](fixtures/Compare.md) covers heading sizes from the first `#`, inline disclosure, task states, nesting, quotes, colors, comments and dividers. Move the caret in both directions. Reverse each selection and try copying it while the markers are visible.
- [Extended](fixtures/Extended.md) covers numbering, suggestions, links, notes, callouts, images, HTML, fences and tables. Use [the local SVG](fixtures/sample.svg) as the image provider's response. Compare click, double-click, triple-click, drag, Shift-click, keyboard entry and focus loss. Verify the cell editor separately from its parent document.
- [Folding](fixtures/Folding.md) covers headings, blank lines, child sections and indentation. Compare Fold all, opening just the parent, arrows across the ellipsis, text insertion, undo and switching modes. Save a copy before testing immediate deletion of hidden text.

## Paired browser runs

These were additional comparisons during development. Their counts describe specific experiments and can overlap. They are separate from the repeatable fixture totals above.

The reference ran in a local, offline Chrome context using the editor and default styles from an installed Obsidian 1.15.1 application. The two editors received identical in-memory notes. A test host supplied synthetic suggestions, link previews and images. No real vault, network requests or community plugins were involved. The repository contains our implementation and test data. It does not redistribute the application, its code or its assets.

| Area | Result |
| --- | --- |
| Headings and lists | 10,037 key steps across six heading levels and 7,306 more with unusual spacing matched. A later pass matched 1,638 marker combinations, 1,890 multi-cursor list steps and 1,368 positions in ordered items and tasks. |
| Indentation and code | Matched 46,586 syntax jumps through indented lists and prose, 82,120 through code in lists and 26,112 keys around fences in quotes. In a separate parser check, 1,800 incremental edits produced the same syntax trees as fresh parses. The same check passed for 14,400 list edits and 2,576 changes around code boundaries. In 432 notes with consecutive code paragraphs, 43,200 disclosure checks and 27,072 syntax jumps matched. |
| List continuations | Matched 121,440 syntax jumps in 1,440 notes. Compared caret coordinates on selected lines across 288 notes in each mode. All 46,056 disclosure checks around indented ordered labels and other markers matched. |
| Formatting across lines | In 65 notes, 11,630 movements and selections matched in each mode. Additional comparisons matched 17,960 syntax jumps across emphasis and heading boundaries, and 17,168 around empty quote prefixes. |
| Folding | Compared 126 layouts, 440 command steps and 9,000 heading ranges in long notes. With immediate deletion enabled, 552 deletion checks and 2,000 additional macOS shortcut checks matched. Of 2,400 history steps, six differed around insertion beside a fold. |
| Pointer selection | All 396 column and modifier gestures matched the ranges, main index and Escape. All 150 gestures across dividers, code, callouts and tables matched the ranges, active cell and selected browser text. Another 126 checks covered selection during and after a click or drag into a blurred editor. In a regular document and in a closed shadow root, 171 quick table drags and 171 drags after a held press matched the active cell, caret and selection area. |
| Callouts | Matched 27,840 navigation steps and 161 drag cases with and without local footnotes. Generated 4,800 combinations of nested quotes, malformed tags, lists and references and verified that the Markdown survived moving the selection in and out. Compared title toggling, nested lists, body links, collapsed references and image loading. Title and body rendering were checked separately from Markdown selection. |
| Quote continuations | Matched the disclosure boundary at 41,740 positions in 900 documents and the selection after 24,576 keys. Another 180 native drags crossed titles, dividers, code, nested callouts and notes. Checked code selections again after focus settled. Compared the whole editing group and its collapsed layout, including blocks outside the tinted callout. |
| HTML | Matched 14,949 reveal checks with markup beside prose, lists, titles and quotes, 5,632 navigation checks around multi-line blocks, and 10,246 Ctrl-arrow checks. For callouts containing multi-line HTML, 4,918 positions matched the disclosure boundary and 23,904 key steps matched the selection. Compared visibility and layout independently. A separate set covered literal HTML in formatting commands. |
| Multiline HTML comments | Matched 42,144 disclosure checks, 27,040 syntax jumps, 18,480 key steps per mode and 1,476 steps editing the delimiters. Another 3,696 edits produced the same syntax tree after incremental and full parses. In 4,800 generated notes, moving the selection left the Markdown unchanged and all 5,014 task widgets mapped to their original markers. |
| Clipboard | 152 copy checks matched plain text, Markdown, formats and source selections. A separate 65 round trips and 78 paste combinations matched. Rich HTML uses a restricted set of elements and destinations. |
| Tables | In Obsidian formatting mode, 282 cell-menu and 188 grip-menu commands matched full Markdown, parent offsets, cell focus and selection. Also matched 114 forward and reverse deletions or cuts, 176 steps after formatting a rectangle, 756 multiline keys and 225 single, double and triple clicks. |
| Table model | A separate randomized preservation test reparsed 34,341 irregular tables through 544,694 edits and compared cell values and alignment. The text model keeps excess values visible when a separator row is too short. |
| Formatting | Of 63,676 synthetic commands, 62,989 matched Markdown and both selection endpoints, including all 12,386 highlight commands. Differences include overlapping styles and cases where the reference rejected the resulting selection. |
| Links and cards | All 99 tag steps, 361 of 362 completion steps, and 45 hover checks matched. The reference threw on an unresolved nested heading in a Markdown suggestion. The library keeps the entered path. |
| Images | Matched 2,640 key cases and 696 selection or editing actions. Separate checks covered sizing, cancellation, path edits, zoom and 48 menu resets or removals in the note and active cells. |
| Direction and input methods | Matched 1,188 composition steps, 1,152 mixed-direction commands and 640 table keys. At 320 px, 2,032 of 2,040 single keys matched. End could land across a space after scrolling a wrapped Hebrew heading. Another 4,032 moves and selections in narrow paragraphs with repeated inline styles matched after separating the active delimiters from the text. |

## Known differences and boundaries

- **Folds.** By default, deleting toward a fold opens it first. To allow immediate deletion of the hidden range, use `createFolding({ revealBeforeDelete: false })`. When typing beside a folded line, the library keeps consecutive characters together even if the reference moves the caret across the next character.
- **Table spacing.** The default preserves padding and original pipes. The demo uses `createTables({ formatting: "obsidian" })`. In that mode, focusing a cell can change the Markdown. The library skips automatic alignment if it could absorb another pipe row or require more than 16 million padded characters. Ragged and malformed tables can look different.
- **Text preservation.** Overlapping emphasis, adjacent comments, unfinished Markdown, repeated formatting at several cursors and malformed references can produce different spans. Editing a callout type preserves its metadata. Wrapping code preserves leading numbers. Full-width bracket conversion waits for IME confirmation.
- **Indented code.** If the first token is a wiki link or comment, its delimiters can affect the next paragraph. In ambiguous cases, the library limits that behavior to the code block. It does not turn unrelated text into a link. Syntax jumps can differ around such boundaries.
- **Wrapping.** When two positions share the same screen coordinates, Home, End and their shifted variants can land on opposite sides of a hidden link or emphasis marker. Horizontal scrolling can also change the hit point in a right-to-left heading.
- **Native selection.** A browser selection inside a rendered block is independent of the CodeMirror document selection. Collapsing a block can move a Shift-click target or remove it. Compare the target under the pointer after layout settles.
- **HTML and assets.** The host approves HTML and provides images. Unapproved tags stay literal. Unmatched closing tags can affect paragraph spacing differently. Rich clipboard HTML can differ in structure and attributes. An image or URL unsupported by the host cannot be checked against a real vault.
- **Platform.** Fonts, scrolling, OS shortcuts, accessibility input and installed keyboard layouts can affect the result. The paired run tested the editor with a stub host. Desktop application commands, sync, plugins and host-specific actions require separate integration tests.

## Local renderer

On macOS, `npm run test:obsidian` compares the library with **Obsidian 1.15.1** in two isolated Chrome contexts. The [adapter](obsidian.mjs) reads the installed renderer from `/Applications/Obsidian.app/Contents/Resources/obsidian.asar`. Set `OBSIDIAN_ASAR` to a trusted local copy at a different path if needed. Other versions fail explicitly because the editor entry point is private and can change.

The adapter replaces startup in memory, supplies a minimal host and serves the two fonts from the same local archive. It runs offline, never opens a vault and leaves the installed app unchanged. CI only uses the recorded fixtures. The package excludes the adapter and the reference application.

Each case places the cursor at offset zero, then compares Markdown, main selection index and all anchor/head pairs after every keystroke. The 166 steps cover heading input, emphasis, links, code, task continuation, indentation and quote selection in both modes. This isolates editor behavior from application startup, plugins, vault settings and OS shortcuts. It does not compare the appearance of the desktop window.
