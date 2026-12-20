import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { build } from "esbuild"
import { fileURLToPath } from "node:url"

const html = await readFile(new URL("index.html", import.meta.url))
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("editor.js", import.meta.url))],
  bundle: true, minify: true, write: false, format: "esm", loader: { ".md": "text", ".svg": "text" },
})
const assets = new Map([
  ["/", ["text/html", html]],
  ["/editor.js", ["text/javascript", bundle.outputFiles[0].contents]],
])
const server = createServer((request, response) => {
  const asset = assets.get(request.url)
  if (!asset || !["GET", "HEAD"].includes(request.method)) {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, {
    "Content-Type": asset[0] + "; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  })
  response.end(asset[1])
})
server.listen(Number(process.env.PORT ?? 5303), "127.0.0.1", () => {
  console.log("pickaxe-md listening on http://127.0.0.1:" + server.address().port)
})
