import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const manifest = JSON.parse(readFileSync("package.json", "utf8"))
const version = process.argv[2] ?? manifest.version
const archive = resolve(`pickaxe-md-${version}.tgz`)
const peers = Object.entries(manifest.peerDependencies).map(([name, range]) => `${name}@${range}`)
const cwd = mkdtempSync(join(tmpdir(), "pickaxe-md-"))
const run = (command, args) => execFileSync(command, args, { cwd, stdio: "inherit" })

try {
  writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}')
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", archive, ...peers])
  const installed = JSON.parse(readFileSync(join(cwd, "node_modules/pickaxe-md/package.json"), "utf8"))
  assert.equal(installed.version, version)
  const imports = Object.keys(manifest.exports).map(path => `import "pickaxe-md${path.slice(1)}"`).join("\n")
  writeFileSync(join(cwd, "consumer.mts"), imports)
  run(process.execPath, ["consumer.mts"])
  run(resolve("node_modules/.bin/tsc"), ["--strict", "--noEmit", "--module", "nodenext", "consumer.mts"])
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
