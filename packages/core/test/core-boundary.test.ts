import * as fs from 'node:fs'
import * as path from 'node:path'

// The Claude Code mod runtime loads packages/core/src directly: only relative, extension-less imports, no host globals.
const SRC = path.resolve(__dirname, '../src')

describe('packages/core/src boundary', () => {
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.ts'))

  it.each(files)('%s imports only sibling core modules and uses no host globals', (file) => {
    const text = fs.readFileSync(path.join(SRC, file), 'utf-8')
    const specifiers = [...text.matchAll(/\bfrom\s+'([^']+)'/g)].map((m) => m[1])
    for (const s of specifiers) expect(s).toMatch(/^\.\/[\w-]+$/)
    expect(text).not.toMatch(/\bimport\s*\(|\brequire\s*\(|\bprocess\.|\bBuffer\b|\bsetTimeout\b|\bsetInterval\b/)
  })
})
