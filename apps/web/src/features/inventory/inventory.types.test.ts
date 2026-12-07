import { describe, expect, it } from 'vitest'
import { anonymizeInventoryText } from './inventory.types'

describe('anonymizeInventoryText', () => {
  const anon = (t: string) => anonymizeInventoryText(t, '/Users/alice/work/app', 'project-2')

  it('replaces the project config path prefix with the anonymized project name', () => {
    expect(anon('/Users/alice/work/app')).toBe('.../project-2')
    expect(anon('/Users/alice/work/app/.claude/skills/x/SKILL.md')).toBe('.../project-2/.claude/skills/x/SKILL.md')
    expect(anon('/Users/alice/work/application/x')).toBe('/Users/user/work/application/x')
  })

  it('anonymizes home paths anywhere in text, incl. Windows', () => {
    expect(anon('Malformed JSON: /home/bob/.claude.json and /Users/carol/x')).toBe('Malformed JSON: /home/user/.claude.json and /Users/user/x')
    expect(anon('Malformed JSON: C:\\Users\\dave\\.claude.json')).toBe('Malformed JSON: C:\\Users\\user\\.claude.json')
    expect(anonymizeInventoryText('Malformed JSON: /Users/x/a', '', '')).toBe('Malformed JSON: /Users/user/a')
  })
})
