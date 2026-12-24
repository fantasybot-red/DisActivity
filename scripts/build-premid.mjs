import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = fileURLToPath(new URL('../', import.meta.url))
const source = join(project, 'vendor', 'PreMiD-Activities')
const submodulePath = 'vendor/PreMiD-Activities'
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const pin = /^160000 ([a-f0-9]{40}) 0\s/.exec(git(project, ['ls-files', '--stage', '--', submodulePath]))?.[1]

if (!pin || !existsSync(join(source, '.git')) || !existsSync(join(source, 'websites', 'general.json'))) {
  throw new Error('Initialize the PreMiD Activities submodule: git submodule update --init --recursive')
}
const revision = git(source, ['rev-parse', 'HEAD'])
if (revision !== pin || git(source, ['status', '--porcelain'])) {
  throw new Error('PreMiD Activities must be clean and match the staged submodule revision before bundling.')
}

for (const [script, args] of [
  ['update-premid.mjs', [source, revision]],
  ['compile-activities.mjs', [source]],
]) {
  execFileSync(process.execPath, [join(project, 'scripts', script), ...args], { cwd: project, stdio: 'inherit' })
}
