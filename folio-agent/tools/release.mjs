// Build an installable, offline-copyable JS distribution for the site repositories.
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const destination = resolve(process.argv[2] ?? '.')
const stage = mkdtempSync(join(tmpdir(), 'folio-agent-release-'))
try {
  const { name, dependencies, version } = JSON.parse(readFileSync(join(root, 'apps/agent/package.json')))
  delete dependencies['@anime/shared']
  const manifest = { name, version, type: 'module', dependencies,
    exports: { './*': './src/*.js' }, imports: { '#shared': './shared/health.js', '#shared/*': './shared/*.js' } }
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2))
  copyFileSync(join(root, 'LICENSE'), join(stage, 'LICENSE'))
  for (const [source, out] of [['apps/agent/src', 'src'], ['packages/shared', 'shared']]) {
    mkdirSync(join(stage, out))
    for (const file of readdirSync(join(root, source))) {
      const input = join(root, source, file)
      if (file.endsWith('.ts')) {
        const code = readFileSync(input, 'utf8').replaceAll("'@anime/shared", "'#shared")
        const { outputText } = ts.transpileModule(code, { fileName: file, compilerOptions: {
          target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, rewriteRelativeImportExtensions: true,
          verbatimModuleSyntax: true,
        } })
        writeFileSync(join(stage, out, file.replace(/\.ts$/, '.js')), outputText)
      } else if (file.endsWith('.json') && file !== 'package.json') {
        copyFileSync(input, join(stage, out, file))
      }
    }
  }
  mkdirSync(destination, { recursive: true })
  execFileSync('npm', ['pack', '--silent', '--pack-destination', destination], { cwd: stage, stdio: 'inherit' })
} finally {
  rmSync(stage, { recursive: true, force: true })
}
