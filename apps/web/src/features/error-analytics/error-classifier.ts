export const ERROR_CATEGORIES = [
  'Rejected',
  'Hook Error',
  'Permission Denied',
  'Timeout',
  'Edit Failed',
  'File Not Found',
  'Exit Code Error',
  'API Error',
  'Other',
] as const

export type ErrorCategory = (typeof ERROR_CATEGORIES)[number]

/** Ordered: first match wins, specific categories before generic ones. */
const RULES: Array<[ErrorCategory, RegExp]> = [
  // First: these quote user content that may contain "timed out", "permission denied", etc.
  [
    'Edit Failed',
    /String to replace not found|File has not been read yet|matches of the string to replace|File has been modified since read/i,
  ],
  ['Rejected', /doesn't want to proceed|tool use was rejected|Request interrupted by user/i],
  ['Hook Error', /hook error|a hook (changed|blocked)|PreToolUse|PostToolUse/i],
  [
    'Permission Denied',
    /Permission for this [\w ]+ was denied|permission denied|<tool_use_error>Blocked|EACCES|Operation not permitted/i,
  ],
  // ponytail: scans the whole message; a long exit-code output mentioning "timed out" lands here. Match first 200 chars if noisy.
  ['Timeout', /timed out|ETIMEDOUT/i],
  ['File Not Found', /File does not exist|No such file or directory|ENOENT/i],
  ['Exit Code Error', /^Exit code \d+/i],
  ['API Error', /API server|Connection error|overloaded|rate.?limit|ENOTFOUND|ECONNRESET/i],
]

export function classifyError(message: string): ErrorCategory {
  for (const [category, re] of RULES) {
    if (re.test(message)) return category
  }
  return 'Other'
}
