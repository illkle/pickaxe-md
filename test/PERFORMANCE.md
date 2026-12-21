# Performance checks

Run `npm ci` on Node.js 26. The three commands below build the library first. CI runs the same checks before release.

## State and table operations

`npm run bench` reports median milliseconds per operation from 13 samples after four warmups. The [benchmark](../scripts/bench.mjs) uses a fully parsed document, warms the table index, and keeps parsing and browser layout outside the timed section. The first jump starts at the beginning of a newly edited note. The table has five columns and auto-alignment is off.

Local measurements on macOS with Node.js 26.15.1 use the same inputs for the previous release commit `eb2206d` and the optimized implementation. The previous cell edit used `write` and `serialize`.

| Operation | Input | Previous ms | Current ms | CI ceiling ms |
| --- | ---: | ---: | ---: | ---: |
| First syntax jump after editing | 5,000 paragraphs | 40.2300 | 0.4467 | 15 |
| Move a caret across one divider | 5,000 dividers | 1.1329 | 0.0180 | 0.8 |
| Look up a cell offset in the last row | 10,000 rows | 0.7832 | <0.001 | 0.1 |
| Change a value in the last row | 10,000 rows | 1.1262 | 0.0336 | 0.9 |

The thresholds catch large regressions and leave room for differences between machines. Repeat noisy runs on the same host before drawing conclusions. A single huge syntax block, a jump across unparsed text and a missing local reference can still require scanning the rest of the note. Structural changes and column resizing can still reformat many rows. CodeMirror transactions, table parsing and DOM work add to the time a user sees.

## Package size

`npm run test:size` uses esbuild to bundle each entry separately as minified ESM. It excludes peer dependencies and measures the gzip output in bytes. Consumers rarely ship every export, so these numbers represent a full entry. Shared code appears in more than one entry.

| Entry | Previous gzip | Current gzip | Limit |
| --- | ---: | ---: | ---: |
| `pickaxe-md` | 2,906 | 2,906 | 3,200 |
| `/core` | 44,908 | 43,672 | 44,500 |
| `/editor` | 14,752 | 13,022 | 13,800 |
| `/syntax` | 6,793 | 6,824 | 7,200 |
| `/tables` | 49,383 | 50,293 | 53,000 |

The shared formatting map adds a small cost to syntax. Table indexing and targeted updates live in the optional tables import. The module isolation tests also check that the core import stays independent of tables.

## Editor lifecycle

`npm run test:memory` needs Google Chrome. It mounts an editor, edits a table cell and destroys the parent 20 times. After allowing queued work to finish, it requests garbage collection through Chrome DevTools Protocol. All 80 weak references to the parent views, nested views and their DOM roots must clear. The test also checks for attached editors and uncaught exceptions. It does not measure total process memory or rule out retention of unrelated objects.
