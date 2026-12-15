import { existsSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
// Both the source package and Yarn file: copy must exercise the canonical source tests.
let root = dirname(fileURLToPath(import.meta.url))
while (!existsSync(join(root, 'scripts/test-somnus.mjs')) || !existsSync(join(root, 'company/backend'))) {
  if (root === parse(root).root) throw new Error('Somnus source checkout not found; run yarn test:somnus from the source repository.')
  root = dirname(root)
}
await (await import(pathToFileURL(join(root, 'scripts/test-somnus.mjs')))).main(['--group', 'backend'])
