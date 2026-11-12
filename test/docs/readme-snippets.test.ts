import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { HELP } from '../../src/collab/args'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const README = readFileSync(join(root, 'README.md'), 'utf8')

type Snippet = { index: number; line: number; lang: string; code: string; skip: string | null }

const LANGS = new Set(['ts', 'tsx', 'js', 'jsx', 'typescript', 'javascript'])
// An HTML comment right before a fence marks an intentionally partial block: <!-- snippet: skip (reason) -->
const SKIP = /^<!--\s*snippet:\s*skip\s*\(([^)]+)\)\s*-->$/

export function extractSnippets(markdown: string): Snippet[] {
  const lines = markdown.split('\n')
  const out: Snippet[] = []
  let n = 0
  for (let i = 0; i < lines.length; i++) {
    const open = /^```(\w*)\s*$/.exec(lines[i]!)
    if (!open) continue
    const start = i
    const body: string[] = []
    for (i++; i < lines.length && !/^```\s*$/.test(lines[i]!); i++) body.push(lines[i]!)
    const lang = open[1]!
    if (!LANGS.has(lang)) continue
    let prev = start - 1
    while (prev >= 0 && lines[prev]!.trim() === '') prev--
    const mark = prev >= 0 ? SKIP.exec(lines[prev]!.trim()) : null
    out.push({ index: n++, line: start + 1, lang, code: body.join('\n'), skip: mark ? mark[1]!.trim() : null })
  }
  return out
}

// No extension: a mapped path that ends in .ts is read as an import written with one.
const at = (p: string) => join(root, 'src', p)
const paths: Record<string, string[]> = { canvasflow: [at('core/index')], 'canvasflow/server': [at('collab/server')] }
for (const name of ['dom', 'ui', 'react', 'vue', 'solid', 'svelte', 'angular', 'preact', 'shadow', 'react-native', 'collab', 'convex']) {
  paths[`canvasflow/${name}`] = [at(`${name}/index`)]
}

/** Type-check every snippet in memory: each one is a module of its own beside the repo's `src`, so it resolves packages like a real file there. */
function check(snippets: Snippet[]): Map<number, string[]> {
  const virtual = new Map<string, string>()
  const names = new Map<string, Snippet>()
  for (const s of snippets) {
    const ext = s.lang === 'tsx' || s.lang === 'jsx' ? 'tsx' : s.lang === 'js' || s.lang === 'javascript' ? 'js' : 'ts'
    const file = join(root, 'test/docs/__snippets__', `snippet-${s.index}.${ext}`)
    // `export {}` makes a snippet without imports a module too, so top-level names never collide between blocks.
    virtual.set(file, `${s.code}\nexport {}\n`)
    names.set(file, s)
  }
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    allowJs: true,
    checkJs: true,
    esModuleInterop: true,
    isolatedModules: true,
    types: ['node'],
    typeRoots: [join(root, 'node_modules/@types')],
    baseUrl: root,
    paths,
  }
  const host = ts.createCompilerHost(options)
  const readFile = host.readFile.bind(host)
  const fileExists = host.fileExists.bind(host)
  host.readFile = (f) => virtual.get(f) ?? readFile(f)
  host.fileExists = (f) => virtual.has(f) || fileExists(f)
  host.getSourceFile = ((orig) => (f: string, lang: ts.ScriptTarget | ts.CreateSourceFileOptions, ...rest: unknown[]) => {
    const text = virtual.get(f)
    if (text !== undefined) return ts.createSourceFile(f, text, lang as ts.ScriptTarget, true)
    return (orig as (...a: unknown[]) => ts.SourceFile | undefined)(f, lang, ...rest)
  })(host.getSourceFile.bind(host))
  const program = ts.createProgram([...virtual.keys()], options, host)
  const errors = new Map<number, string[]>()
  for (const [file, s] of names) {
    const sf = program.getSourceFile(file)!
    const diags = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)]
    for (const d of diags) {
      const pos = d.start === undefined ? { line: 0 } : sf.getLineAndCharacterOfPosition(d.start)
      const text = ts.flattenDiagnosticMessageText(d.messageText, '\n')
      const list = errors.get(s.index) ?? []
      // Report README line numbers: the fence opens on `s.line`, the code starts on the next one.
      list.push(`README.md:${s.line + 1 + pos.line} TS${d.code}: ${text}`)
      errors.set(s.index, list)
    }
  }
  return errors
}

describe('README code blocks', () => {
  const snippets = extractSnippets(README)
  const checked = snippets.filter((s) => !s.skip)

  it('finds the blocks', () => {
    expect(snippets.length).toBeGreaterThan(5)
  })

  it('every skipped block says why', () => {
    for (const s of snippets) if (s.skip !== null) expect(s.skip.length, `README.md:${s.line}`).toBeGreaterThan(3)
  })

  it('every ts, tsx and js block compiles against src', () => {
    const errors = check(checked)
    const report = [...errors.values()].flat()
    expect(report, report.join('\n')).toEqual([])
  }, 60_000)

  it('detects a snippet that stops compiling', () => {
    const bad = extractSnippets('```ts\nimport { createEditor } from \'canvasflow\'\ncreateEditor().noSuchMethod()\n```\n')
    expect([...check(bad).values()].flat().length).toBeGreaterThan(0)
    const good = extractSnippets('```ts\nimport { createEditor } from \'canvasflow\'\ncreateEditor().undo()\n```\n')
    expect(check(good).size).toBe(0)
    // Two TypeScript programs: on a loaded machine they take longer than the default 5 s, like the full check above.
  }, 60_000)

  it('lists every entry point of package.json', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { exports: Record<string, unknown> }
    for (const key of Object.keys(pkg.exports)) {
      if (key === './package.json') continue
      const name = key === '.' ? 'canvasflow' : `canvasflow${key.slice(1)}`
      expect(README, `entry point ${name}`).toContain(`| \`${name}\` |`)
    }
  })

  it('documents every flag of the server command', () => {
    const flags = HELP.match(/--[a-z][a-z-]*/g) ?? []
    expect(flags.length).toBeGreaterThan(5)
    for (const flag of new Set(flags)) expect(README, flag).toContain(flag)
  })
})
