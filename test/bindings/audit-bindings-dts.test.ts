import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import path from 'node:path'

// An inferred return type of `h(...)` makes tsup spell out every CSS property of the host element in dist/preact.d.ts (about 60 KB).
describe('preact declaration size', () => {
  it('writes the component return types out', () => {
    const root = path.resolve(__dirname, '../..')
    const config = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })!
    const program = ts.createProgram([path.join(root, 'src/preact/index.ts')], config.options)
    const checker = program.getTypeChecker()
    const source = program.getSourceFile(path.join(root, 'src/preact/index.ts'))!
    const mod = checker.getSymbolAtLocation(source)!
    for (const name of ['CanvasFlow', 'CanvasFlowCanvas']) {
      const fn = checker.getExportsOfModule(mod).find((s) => s.name === name)!
      const sig = checker.getTypeOfSymbolAtLocation(fn, source).getCallSignatures()[0]!
      const text = checker.typeToString(checker.getReturnTypeOfSignature(sig), undefined, ts.TypeFormatFlags.NoTruncation)
      expect(text.length, name).toBeLessThan(120)
    }
  }, 60_000)
})
