import { describe, it, expect } from 'vitest'
import { classifyError, ERROR_CATEGORIES } from './error-classifier'
import type { ErrorCategory } from './error-classifier'

const CASES: Array<[string, ErrorCategory]> = [
  // One anonymized example per category
  ["The user doesn't want to proceed with this tool use. The tool use was rejected.", 'Rejected'],
  ['[Request interrupted by user for tool use]', 'Rejected'],
  ['PreToolUse:Bash hook error: [guard.sh]: blocked', 'Hook Error'],
  ['Permission for this tool use was denied.', 'Permission Denied'],
  ['<tool_use_error>Blocked: path is outside the allowed directories</tool_use_error>', 'Permission Denied'],
  ['Command timed out after 2m 0.0s', 'Timeout'],
  ['<tool_use_error>String to replace not found in file.</tool_use_error>', 'Edit Failed'],
  ['File has not been read yet. Read it first before writing to it.', 'Edit Failed'],
  ['File does not exist. Current working directory: /home/user/project', 'File Not Found'],
  ['Exit code 2\nsome failing output', 'Exit Code Error'],
  ['API Error: Connection error.', 'API Error'],
  ['API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}', 'API Error'],
  // Precedence
  ['Exit code 1\ncp: x: No such file or directory', 'File Not Found'],
  ['Exit code 255\ngit@host: Permission denied (publickey).', 'Permission Denied'],
  [
    "The classifier gave no verdict and permission for this tool use was denied because a hook changed this call's input",
    'Hook Error',
  ],
  ['Exit code 127\ncommand not found: foo', 'Exit Code Error'],
  ['Port 3000 is in use', 'Other'],
  ['<tool_use_error>String to replace not found in file.\nString: request timed out', 'Edit Failed'],
  ['<tool_use_error>String to replace not found in file.\nString: permission denied', 'Edit Failed'],
]

describe('classifyError', () => {
  it.each(CASES)('%s -> %s', (message, expected) => {
    expect(classifyError(message)).toBe(expected)
  })

  it('lists API Error and Other among the fixed categories', () => {
    expect(ERROR_CATEGORIES).toContain('API Error')
    expect(ERROR_CATEGORIES[ERROR_CATEGORIES.length - 1]).toBe('Other')
  })
})
