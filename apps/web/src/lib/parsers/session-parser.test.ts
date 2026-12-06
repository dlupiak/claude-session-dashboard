import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { parseDetail, parseSummary } from './session-parser'

describe('parseSubagentSkills', () => {
  let tempDir: string
  let testFiles: string[]

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-subagent-skills-'))
    testFiles = []
  })

  afterEach(() => {
    // Clean up test files
    for (const file of testFiles) {
      try {
        if (fs.existsSync(file)) {
          fs.unlinkSync(file)
        }
      } catch {
        // Ignore cleanup errors
      }
    }

    // Clean up temp directory
    try {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true })
      }
    } catch {
      // Ignore cleanup errors
    }
  })

  function createSessionJSONL(lines: string[]): string {
    const filePath = path.join(tempDir, `session-${Date.now()}-${Math.random()}.jsonl`)
    fs.writeFileSync(filePath, lines.join('\n'), 'utf-8')
    testFiles.push(filePath)
    return filePath
  }

  function createSubagentFile(sessionPath: string, agentId: string, lines: string[]): string {
    const subagentDir = sessionPath.replace(/\.jsonl$/, '')
    const subagentsDir = path.join(subagentDir, 'subagents')
    fs.mkdirSync(subagentsDir, { recursive: true })
    const subagentPath = path.join(subagentsDir, `agent-${agentId}.jsonl`)
    fs.writeFileSync(subagentPath, lines.join('\n'), 'utf-8')
    testFiles.push(subagentPath)
    return subagentPath
  }

  function makeSessionWithAgent(agentId: string): string[] {
    return [
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-01-01T10:00:00Z',
        message: {
          model: 'claude-opus-4-6',
          content: [
            {
              type: 'tool_use',
              name: 'Task',
              id: 'task1',
              input: { subagent_type: 'implementer', description: 'Do work' },
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'progress',
        timestamp: '2026-01-01T10:01:00Z',
        parentToolUseID: 'task1',
        data: { agentId },
      }),
    ]
  }

  /** Helper to create a <command-name> style injected skill user message */
  function makeInjectedSkillMessage(skillName: string, timestamp: string): string {
    return JSON.stringify({
      type: 'user',
      timestamp,
      message: {
        content: [
          {
            type: 'text',
            text: `<command-message>${skillName}</command-message>\n<command-name>${skillName}</command-name>\n<skill-format>true</skill-format>`,
          },
          {
            type: 'text',
            text: `Base directory for this skill: /path/to/.claude/skills/${skillName}\n\n# ${skillName} Skill Content\n...`,
          },
        ],
      },
    })
  }

  /** Helper to create a legacy Skill tool_use assistant message */
  function makeLegacySkillMessage(
    skillName: string,
    timestamp: string,
    toolUseId: string,
    args?: string,
  ): string {
    return JSON.stringify({
      type: 'assistant',
      timestamp,
      message: {
        model: 'claude-opus-4-6',
        content: [
          {
            type: 'tool_use',
            name: 'Skill',
            id: toolUseId,
            input: args ? { skill: skillName, args } : { skill: skillName },
          },
        ],
      },
    })
  }

  describe('injected skills via <command-name>', () => {
    it('should detect a single injected skill from user messages', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-001'))

      createSubagentFile(sessionPath, 'agent-001', [
        JSON.stringify({
          type: 'user',
          timestamp: '2026-01-01T10:01:00Z',
          message: {
            content: [
              { type: 'text', text: 'You are a Senior Full-Stack Engineer...' },
            ],
          },
        }),
        makeInjectedSkillMessage('testing', '2026-01-01T10:01:01Z'),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].agentId).toBe('agent-001')
      expect(result.agents[0].skills).toHaveLength(1)

      const skill = result.agents[0].skills![0]
      expect(skill.skill).toBe('testing')
      expect(skill.args).toBeNull()
      expect(skill.source).toBe('injected')
      expect(skill.timestamp).toBe('2026-01-01T10:01:01Z')
      expect(skill.toolUseId).toContain('injected-testing')
    })

    it('should detect multiple injected skills at same timestamp', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-002'))

      createSubagentFile(sessionPath, 'agent-002', [
        JSON.stringify({
          type: 'user',
          timestamp: '2026-01-01T10:01:00Z',
          message: {
            content: [
              { type: 'text', text: 'You are a Senior Full-Stack Engineer...' },
            ],
          },
        }),
        makeInjectedSkillMessage('tanstack-start', '2026-01-01T10:01:01Z'),
        makeInjectedSkillMessage('typescript-rules', '2026-01-01T10:01:01Z'),
        makeInjectedSkillMessage('react-rules', '2026-01-01T10:01:01Z'),
        makeInjectedSkillMessage('uiux', '2026-01-01T10:01:01Z'),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].skills).toHaveLength(4)

      const skillNames = result.agents[0].skills!.map((s) => s.skill)
      expect(skillNames).toEqual(['tanstack-start', 'typescript-rules', 'react-rules', 'uiux'])

      // All should be marked as injected
      for (const skill of result.agents[0].skills!) {
        expect(skill.source).toBe('injected')
        expect(skill.args).toBeNull()
      }
    })

    it('should return empty array when no injected skills exist', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-003'))

      createSubagentFile(sessionPath, 'agent-003', [
        JSON.stringify({
          type: 'user',
          timestamp: '2026-01-01T10:01:00Z',
          message: {
            content: [
              { type: 'text', text: 'You are a Senior Full-Stack Engineer...' },
            ],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:00Z',
          message: {
            model: 'claude-opus-4-6',
            content: [
              {
                type: 'tool_use',
                name: 'Read',
                id: 'read1',
                input: { file_path: '/test.ts' },
              },
            ],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].skills).toEqual([])
    })

    it('should only check first 20 messages for injected skills', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-004'))

      // Build 25 messages: skills at lines 2 and 22
      const lines: string[] = [
        // Line 1: initial prompt
        JSON.stringify({
          type: 'user',
          timestamp: '2026-01-01T10:01:00Z',
          message: { content: [{ type: 'text', text: 'Initial prompt' }] },
        }),
        // Line 2: injected skill (within first 20)
        makeInjectedSkillMessage('early-skill', '2026-01-01T10:01:01Z'),
      ]

      // Lines 3-20: filler assistant/user messages
      for (let i = 3; i <= 20; i++) {
        lines.push(
          JSON.stringify({
            type: 'assistant',
            timestamp: `2026-01-01T10:0${Math.floor(i / 10)}:${String(i % 60).padStart(2, '0')}Z`,
            message: {
              model: 'claude-opus-4-6',
              content: [{ type: 'text', text: `Message ${i}` }],
            },
          }),
        )
      }

      // Line 21+: injected skill AFTER the 20-message window (should not be detected as injected)
      lines.push(makeInjectedSkillMessage('late-skill', '2026-01-01T10:30:00Z'))

      createSubagentFile(sessionPath, 'agent-004', lines)

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      const skills = result.agents[0].skills!
      // Only the early skill should be detected (within first 20 lines)
      const skillNames = skills.map((s) => s.skill)
      expect(skillNames).toContain('early-skill')
      expect(skillNames).not.toContain('late-skill')
    })
  })

  describe('legacy Skill tool_use blocks (backward compatibility)', () => {
    it('should still detect legacy Skill tool_use blocks in assistant messages', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-005'))

      createSubagentFile(sessionPath, 'agent-005', [
        makeLegacySkillMessage('testing', '2026-01-01T10:02:00Z', 'skill1', '--coverage'),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].skills).toHaveLength(1)

      const skill = result.agents[0].skills![0]
      expect(skill.skill).toBe('testing')
      expect(skill.args).toBe('--coverage')
      expect(skill.source).toBe('invoked')
      expect(skill.toolUseId).toBe('skill1')
    })

    it('should handle legacy Skill with null args', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-006'))

      createSubagentFile(sessionPath, 'agent-006', [
        makeLegacySkillMessage('typescript-rules', '2026-01-01T10:02:00Z', 'skill1'),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].skills).toHaveLength(1)

      const skill = result.agents[0].skills![0]
      expect(skill.skill).toBe('typescript-rules')
      expect(skill.args).toBeNull()
      expect(skill.source).toBe('invoked')
    })
  })

  describe('mixed injected and legacy skills', () => {
    it('should detect both injected and legacy skills in same file', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-007'))

      createSubagentFile(sessionPath, 'agent-007', [
        // Injected skills near the start
        makeInjectedSkillMessage('typescript-rules', '2026-01-01T10:01:01Z'),
        makeInjectedSkillMessage('react-rules', '2026-01-01T10:01:01Z'),
        // Legacy invoked skill later
        makeLegacySkillMessage('testing', '2026-01-01T10:05:00Z', 'skill1', '--verbose'),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      const skills = result.agents[0].skills!
      expect(skills).toHaveLength(3)

      // Injected skills
      expect(skills[0].skill).toBe('typescript-rules')
      expect(skills[0].source).toBe('injected')
      expect(skills[1].skill).toBe('react-rules')
      expect(skills[1].source).toBe('injected')

      // Invoked skill
      expect(skills[2].skill).toBe('testing')
      expect(skills[2].source).toBe('invoked')
      expect(skills[2].args).toBe('--verbose')
    })
  })

  describe('empty file', () => {
    it('should return empty array for empty subagent file', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-010'))

      createSubagentFile(sessionPath, 'agent-010', [''])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].agentId).toBe('agent-010')
      expect(result.agents[0].skills).toEqual([])
    })
  })

  describe('malformed JSON lines', () => {
    it('should skip malformed JSON lines and return valid skills', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-011'))

      createSubagentFile(sessionPath, 'agent-011', [
        makeInjectedSkillMessage('testing', '2026-01-01T10:01:01Z'),
        'invalid json line {{{',
        makeInjectedSkillMessage('typescript-rules', '2026-01-01T10:01:01Z'),
        'another bad line',
        makeLegacySkillMessage('react-rules', '2026-01-01T10:05:00Z', 'skill1'),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].skills).toHaveLength(3)

      const skills = result.agents[0].skills!
      expect(skills[0].skill).toBe('testing')
      expect(skills[0].source).toBe('injected')
      expect(skills[1].skill).toBe('typescript-rules')
      expect(skills[1].source).toBe('injected')
      expect(skills[2].skill).toBe('react-rules')
      expect(skills[2].source).toBe('invoked')
    })
  })

  describe('agentId extraction', () => {
    it('should extract agentId from progress message data', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-alpha'))

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].agentId).toBe('agent-alpha')
    })

    it('should handle missing agentId gracefully (no progress message)', async () => {
      const sessionPath = createSessionJSONL([
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:00Z',
          message: {
            model: 'claude-opus-4-6',
            content: [
              {
                type: 'tool_use',
                name: 'Task',
                id: 'task1',
                input: { subagent_type: 'implementer', description: 'Build feature' },
              },
            ],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].agentId).toBeUndefined()
      expect(result.agents[0].skills).toBeUndefined()
    })

    it('should handle progress message without agentId field', async () => {
      const sessionPath = createSessionJSONL([
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:00Z',
          message: {
            model: 'claude-opus-4-6',
            content: [
              {
                type: 'tool_use',
                name: 'Task',
                id: 'task1',
                input: { subagent_type: 'implementer', description: 'Build feature' },
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'progress',
          timestamp: '2026-01-01T10:01:00Z',
          parentToolUseID: 'task1',
          data: { someOtherField: 'value' },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].agentId).toBeUndefined()
      expect(result.agents[0].skills).toBeUndefined()
    })
  })

  describe('multiple agents in one session', () => {
    it('should parse skills for multiple agents correctly', async () => {
      const sessionPath = createSessionJSONL([
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:00Z',
          message: {
            model: 'claude-opus-4-6',
            content: [
              {
                type: 'tool_use',
                name: 'Task',
                id: 'task1',
                input: { subagent_type: 'implementer', description: 'Implement feature' },
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'progress',
          timestamp: '2026-01-01T10:01:00Z',
          parentToolUseID: 'task1',
          data: { agentId: 'agent-impl' },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T11:00:00Z',
          message: {
            model: 'claude-opus-4-6',
            content: [
              {
                type: 'tool_use',
                name: 'Task',
                id: 'task2',
                input: { subagent_type: 'qa', description: 'Test feature' },
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'progress',
          timestamp: '2026-01-01T11:01:00Z',
          parentToolUseID: 'task2',
          data: { agentId: 'agent-qa' },
        }),
      ])

      // Implementer agent with injected skills
      createSubagentFile(sessionPath, 'agent-impl', [
        makeInjectedSkillMessage('typescript-rules', '2026-01-01T10:01:01Z'),
        makeInjectedSkillMessage('react-rules', '2026-01-01T10:01:01Z'),
      ])

      // QA agent with injected skill + legacy invoked skill
      createSubagentFile(sessionPath, 'agent-qa', [
        makeInjectedSkillMessage('testing', '2026-01-01T11:01:01Z'),
        makeLegacySkillMessage('quality-check', '2026-01-01T11:05:00Z', 'skill-qc', '--strict'),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(2)

      const implAgent = result.agents.find((a) => a.agentId === 'agent-impl')
      expect(implAgent).toBeDefined()
      expect(implAgent!.skills).toHaveLength(2)
      expect(implAgent!.skills![0].skill).toBe('typescript-rules')
      expect(implAgent!.skills![0].source).toBe('injected')
      expect(implAgent!.skills![1].skill).toBe('react-rules')
      expect(implAgent!.skills![1].source).toBe('injected')

      const qaAgent = result.agents.find((a) => a.agentId === 'agent-qa')
      expect(qaAgent).toBeDefined()
      expect(qaAgent!.skills).toHaveLength(2)
      expect(qaAgent!.skills![0].skill).toBe('testing')
      expect(qaAgent!.skills![0].source).toBe('injected')
      expect(qaAgent!.skills![1].skill).toBe('quality-check')
      expect(qaAgent!.skills![1].source).toBe('invoked')
      expect(qaAgent!.skills![1].args).toBe('--strict')
    })
  })

  describe('background agent agentId extraction', () => {
    /**
     * Helper to create a user message with tool_result text content
     * mimicking a background agent launch result.
     * Background agents (run_in_background: true) emit NO progress messages.
     * Their agentId comes from text content in the tool_result block.
     */
    function makeBackgroundAgentResult(toolUseId: string, agentId: string): string {
      return JSON.stringify({
        type: 'user',
        timestamp: '2026-01-01T10:01:30Z',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: toolUseId,
              content: [
                {
                  type: 'text',
                  text: `Async agent launched successfully.\nagentId: ${agentId} (internal ID - do not mention to user. Use to resume later if needed.)\nThe agent is working in the background. You will be notified automatically when it completes.\nContinue with other tasks.\noutput_file: /private/tmp/claude-501/task-output.json`,
                },
              ],
            },
          ],
        },
      })
    }

    /**
     * Helper to create a session with a background agent (no progress messages).
     * The Task tool_use is followed by a user message with tool_result text
     * containing the agentId.
     */
    function makeSessionWithBackgroundAgent(toolUseId: string, agentId: string): string[] {
      return [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:00Z',
          message: {
            model: 'claude-opus-4-6',
            content: [
              {
                type: 'tool_use',
                name: 'Task',
                id: toolUseId,
                input: {
                  subagent_type: 'implementer',
                  description: 'Background work',
                },
              },
            ],
          },
        }),
        makeBackgroundAgentResult(toolUseId, agentId),
      ]
    }

    it('should extract agentId from background agent tool_result text', async () => {
      const sessionPath = createSessionJSONL(
        makeSessionWithBackgroundAgent('bg-task1', 'aa1bbed'),
      )

      createSubagentFile(sessionPath, 'aa1bbed', [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:00Z',
          message: {
            model: 'claude-opus-4-6',
            content: [{ type: 'text', text: 'Working on it...' }],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].agentId).toBe('aa1bbed')
      expect(result.agents[0].subagentType).toBe('implementer')
    })

    it('should extract agentId from background agent without any progress messages', async () => {
      // Verify that NO progress message is needed for background agents
      const sessionPath = createSessionJSONL(
        makeSessionWithBackgroundAgent('bg-task2', 'bb2ccef'),
      )

      // Don't create subagent file to isolate just the agentId extraction
      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      // agentId should be extracted from text, even without progress messages
      expect(result.agents[0].agentId).toBe('bb2ccef')
    })

    it('should link background agent to subagent JSONL for skills and tokens', async () => {
      const sessionPath = createSessionJSONL(
        makeSessionWithBackgroundAgent('bg-task3', 'cc3ddef'),
      )

      createSubagentFile(sessionPath, 'cc3ddef', [
        makeInjectedSkillMessage('typescript-rules', '2026-01-01T10:01:01Z'),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:00Z',
          requestId: 'req1',
          message: {
            model: 'claude-opus-4-6',
            usage: {
              input_tokens: 1000,
              output_tokens: 200,
              cache_read_input_tokens: 500,
              cache_creation_input_tokens: 100,
            },
            content: [
              { type: 'tool_use', name: 'Read', id: 'r1', input: { file_path: '/test.ts' } },
            ],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      const agent = result.agents[0]
      expect(agent.agentId).toBe('cc3ddef')
      expect(agent.skills).toHaveLength(1)
      expect(agent.skills![0].skill).toBe('typescript-rules')
      // Background agent tokens come from subagent JSONL
      expect(agent.tokens).toBeDefined()
      expect(agent.tokens!.inputTokens).toBe(1000)
      expect(agent.tokens!.outputTokens).toBe(200)
    })
  })

  describe('subagent token accumulation', () => {
    it('should accumulate tokens across multiple requests in subagent JSONL', async () => {
      const sessionPath = createSessionJSONL(
        makeSessionWithAgent('agent-accum'),
      )

      // Subagent file with 3 different requests, each with token usage
      createSubagentFile(sessionPath, 'agent-accum', [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:00Z',
          requestId: 'req-1',
          message: {
            model: 'claude-opus-4-6',
            usage: {
              input_tokens: 10000,
              output_tokens: 2000,
              cache_read_input_tokens: 5000,
              cache_creation_input_tokens: 1000,
            },
            content: [{ type: 'text', text: 'Response 1' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:03:00Z',
          requestId: 'req-2',
          message: {
            model: 'claude-opus-4-6',
            usage: {
              input_tokens: 20000,
              output_tokens: 3000,
              cache_read_input_tokens: 8000,
              cache_creation_input_tokens: 2000,
            },
            content: [{ type: 'text', text: 'Response 2' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:04:00Z',
          requestId: 'req-3',
          message: {
            model: 'claude-opus-4-6',
            usage: {
              input_tokens: 16000,
              output_tokens: 4000,
              cache_read_input_tokens: 7000,
              cache_creation_input_tokens: 3000,
            },
            content: [{ type: 'text', text: 'Response 3' }],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      const agent = result.agents[0]

      // Foreground agents get tokens from progress messages, not subagent JSONL.
      // The progress tokens are already tracked separately.
      // But if no progress tokens exist, subagent tokens are used.
      // Since makeSessionWithAgent has a progress message without usage data,
      // the agent won't have progress-based tokens, so subagent tokens are used.

      // The key assertion: tokens should be CUMULATIVE (sum of all 3 requests)
      // not just the last request's tokens
      expect(agent.tokens).toBeDefined()
      expect(agent.tokens!.inputTokens).toBe(10000 + 20000 + 16000) // 46000
      expect(agent.tokens!.outputTokens).toBe(2000 + 3000 + 4000) // 9000
      expect(agent.tokens!.cacheReadInputTokens).toBe(5000 + 8000 + 7000) // 20000
      expect(agent.tokens!.cacheCreationInputTokens).toBe(1000 + 2000 + 3000) // 6000
    })

    it('should deduplicate tokens by requestId in subagent JSONL', async () => {
      const sessionPath = createSessionJSONL(
        makeSessionWithAgent('agent-dedup'),
      )

      // Two messages with the SAME requestId should only count once
      createSubagentFile(sessionPath, 'agent-dedup', [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:00Z',
          requestId: 'req-same',
          message: {
            model: 'claude-opus-4-6',
            usage: {
              input_tokens: 5000,
              output_tokens: 1000,
              cache_read_input_tokens: 2000,
              cache_creation_input_tokens: 500,
            },
            content: [{ type: 'text', text: 'First message of request' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:01Z',
          requestId: 'req-same',
          message: {
            model: 'claude-opus-4-6',
            usage: {
              input_tokens: 5000,
              output_tokens: 1000,
              cache_read_input_tokens: 2000,
              cache_creation_input_tokens: 500,
            },
            content: [
              { type: 'tool_use', name: 'Read', id: 'r1', input: { file_path: '/test.ts' } },
            ],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:03:00Z',
          requestId: 'req-different',
          message: {
            model: 'claude-opus-4-6',
            usage: {
              input_tokens: 8000,
              output_tokens: 2000,
              cache_read_input_tokens: 3000,
              cache_creation_input_tokens: 1000,
            },
            content: [{ type: 'text', text: 'Different request' }],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      const agent = result.agents[0]
      expect(agent.tokens).toBeDefined()
      // Only 2 unique requests counted: req-same (once) + req-different
      expect(agent.tokens!.inputTokens).toBe(5000 + 8000) // 13000
      expect(agent.tokens!.outputTokens).toBe(1000 + 2000) // 3000
    })
  })

  describe('requestId deduplication in main parser', () => {
    it('should deduplicate assistant message tokens by requestId', async () => {
      const sessionPath = createSessionJSONL([
        // Two assistant messages with SAME requestId — should count only once
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:00Z',
          requestId: 'req-dup-1',
          message: {
            model: 'claude-sonnet-4-20250514',
            usage: {
              input_tokens: 10000,
              output_tokens: 2000,
              cache_read_input_tokens: 5000,
              cache_creation_input_tokens: 1000,
            },
            content: [{ type: 'text', text: 'First part of response' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:01Z',
          requestId: 'req-dup-1',
          message: {
            model: 'claude-sonnet-4-20250514',
            usage: {
              input_tokens: 10000,
              output_tokens: 2000,
              cache_read_input_tokens: 5000,
              cache_creation_input_tokens: 1000,
            },
            content: [
              { type: 'tool_use', name: 'Read', id: 'r1', input: { file_path: '/test.ts' } },
            ],
          },
        }),
        // One assistant message with DIFFERENT requestId — should be counted
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:01:00Z',
          requestId: 'req-unique-1',
          message: {
            model: 'claude-sonnet-4-20250514',
            usage: {
              input_tokens: 8000,
              output_tokens: 3000,
              cache_read_input_tokens: 4000,
              cache_creation_input_tokens: 500,
            },
            content: [{ type: 'text', text: 'Different request' }],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      // Only 2 unique requests: req-dup-1 (once) + req-unique-1
      expect(result.totalTokens.inputTokens).toBe(10000 + 8000)
      expect(result.totalTokens.outputTokens).toBe(2000 + 3000)
      expect(result.totalTokens.cacheReadInputTokens).toBe(5000 + 4000)
      expect(result.totalTokens.cacheCreationInputTokens).toBe(1000 + 500)
    })

    it('should still count assistant messages without requestId', async () => {
      const sessionPath = createSessionJSONL([
        // Message without requestId — always counted
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:00Z',
          message: {
            model: 'claude-sonnet-4-20250514',
            usage: {
              input_tokens: 5000,
              output_tokens: 1000,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            content: [{ type: 'text', text: 'Response' }],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.totalTokens.inputTokens).toBe(5000)
      expect(result.totalTokens.outputTokens).toBe(1000)
    })

    it('should deduplicate progress message tokens by requestId', async () => {
      const sessionPath = createSessionJSONL([
        // Agent dispatch
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:00Z',
          message: {
            model: 'claude-sonnet-4-20250514',
            content: [
              {
                type: 'tool_use',
                name: 'Task',
                id: 'task-prog',
                input: { subagent_type: 'implementer', description: 'Work' },
              },
            ],
          },
        }),
        // Two progress messages with SAME requestId — should count only once
        JSON.stringify({
          type: 'progress',
          timestamp: '2026-01-01T10:01:00Z',
          parentToolUseID: 'task-prog',
          requestId: 'req-prog-dup',
          data: {
            agentId: 'agent-prog-dedup',
            message: {
              message: {
                model: 'claude-sonnet-4-20250514',
                usage: {
                  input_tokens: 7000,
                  output_tokens: 1500,
                  cache_read_input_tokens: 3000,
                  cache_creation_input_tokens: 0,
                },
              },
            },
          },
        }),
        JSON.stringify({
          type: 'progress',
          timestamp: '2026-01-01T10:01:01Z',
          parentToolUseID: 'task-prog',
          requestId: 'req-prog-dup',
          data: {
            agentId: 'agent-prog-dedup',
            message: {
              message: {
                model: 'claude-sonnet-4-20250514',
                usage: {
                  input_tokens: 7000,
                  output_tokens: 1500,
                  cache_read_input_tokens: 3000,
                  cache_creation_input_tokens: 0,
                },
              },
            },
          },
        }),
        // One progress message with DIFFERENT requestId — should be counted
        JSON.stringify({
          type: 'progress',
          timestamp: '2026-01-01T10:02:00Z',
          parentToolUseID: 'task-prog',
          requestId: 'req-prog-unique',
          data: {
            agentId: 'agent-prog-dedup',
            message: {
              message: {
                model: 'claude-sonnet-4-20250514',
                usage: {
                  input_tokens: 5000,
                  output_tokens: 1000,
                  cache_read_input_tokens: 2000,
                  cache_creation_input_tokens: 0,
                },
              },
            },
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      // Only 2 unique progress requests counted (req-prog-dup once + req-prog-unique)
      expect(result.totalTokens.inputTokens).toBe(7000 + 5000)
      expect(result.totalTokens.outputTokens).toBe(1500 + 1000)
      expect(result.totalTokens.cacheReadInputTokens).toBe(3000 + 2000)
    })

    it('should deduplicate tokensByModel when same requestId appears twice', async () => {
      const sessionPath = createSessionJSONL([
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:00Z',
          requestId: 'req-model-dup',
          message: {
            model: 'claude-sonnet-4-20250514',
            usage: {
              input_tokens: 10000,
              output_tokens: 2000,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            content: [{ type: 'text', text: 'First part' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:00:01Z',
          requestId: 'req-model-dup',
          message: {
            model: 'claude-sonnet-4-20250514',
            usage: {
              input_tokens: 10000,
              output_tokens: 2000,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            content: [
              {
                type: 'tool_use',
                name: 'Write',
                id: 'w1',
                input: { file_path: '/a.ts', content: 'x' },
              },
            ],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      const modelTokens = result.tokensByModel['claude-sonnet-4-20250514']
      expect(modelTokens).toBeDefined()
      expect(modelTokens.inputTokens).toBe(10000) // not 20000
      expect(modelTokens.outputTokens).toBe(2000) // not 4000
    })
  })

  describe('edge cases', () => {
    it('should handle non-existent subagent file gracefully', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-nonexistent'))

      // Don't create the subagent file
      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].agentId).toBe('agent-nonexistent')
      expect(result.agents[0].skills).toBeUndefined()
    })

    it('should handle legacy Skill block without input field', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-008'))

      createSubagentFile(sessionPath, 'agent-008', [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:00Z',
          message: {
            model: 'claude-opus-4-6',
            content: [
              {
                type: 'tool_use',
                name: 'Skill',
                id: 'skill1',
                // Missing input field
              },
            ],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].skills).toEqual([])
    })

    it('should handle legacy Skill block with input but missing skill field', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-009'))

      createSubagentFile(sessionPath, 'agent-009', [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:00Z',
          message: {
            model: 'claude-opus-4-6',
            content: [
              {
                type: 'tool_use',
                name: 'Skill',
                id: 'skill1',
                input: { args: '--coverage' }, // Missing skill field
              },
            ],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].skills).toEqual([])
    })

    it('should handle user messages with text but no <command-name> marker', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-012'))

      createSubagentFile(sessionPath, 'agent-012', [
        JSON.stringify({
          type: 'user',
          timestamp: '2026-01-01T10:01:00Z',
          message: {
            content: [
              { type: 'text', text: 'This is just a regular user message with no skill markers.' },
            ],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].skills).toEqual([])
    })

    it('should handle user message with content that has only tool_result blocks (no text)', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-013'))

      createSubagentFile(sessionPath, 'agent-013', [
        JSON.stringify({
          type: 'user',
          timestamp: '2026-01-01T10:01:00Z',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'some-id', content: 'result text' },
            ],
          },
        }),
      ])

      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')

      expect(result.agents).toHaveLength(1)
      expect(result.agents[0].skills).toEqual([])
    })
  })

  describe('apiCalls counting', () => {
    const usage = {
      input_tokens: 100,
      output_tokens: 10,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    }

    function assistantWithUsage(requestId: string, model: string): string {
      return JSON.stringify({
        type: 'assistant',
        timestamp: '2026-01-01T10:02:00Z',
        requestId,
        message: { model, usage, content: [{ type: 'text', text: 'x' }] },
      })
    }

    it('counts one API call per distinct requestId per model', async () => {
      const sessionPath = createSessionJSONL([
        assistantWithUsage('req-a', 'claude-opus-5-5'),
        assistantWithUsage('req-b', 'claude-opus-5-5'),
      ])
      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')
      expect(result.tokensByModel['claude-opus-5-5'].apiCalls).toBe(2)
    })

    it('counts a duplicated requestId once', async () => {
      const sessionPath = createSessionJSONL([
        assistantWithUsage('req-a', 'claude-opus-5-5'),
        assistantWithUsage('req-a', 'claude-opus-5-5'),
      ])
      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')
      expect(result.tokensByModel['claude-opus-5-5'].apiCalls).toBe(1)
    })

    it('adds subagent JSONL requests to the subagent model', async () => {
      const sessionPath = createSessionJSONL(makeSessionWithAgent('agent-calls'))
      createSubagentFile(sessionPath, 'agent-calls', [
        assistantWithUsage('sub-1', 'claude-haiku-4-5'),
        assistantWithUsage('sub-2', 'claude-haiku-4-5'),
      ])
      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')
      expect(result.tokensByModel['claude-haiku-4-5'].apiCalls).toBe(2)
    })

    it('does not double-count when progress tokens are replaced by subagent JSONL', async () => {
      const progress = (requestId: string): string =>
        JSON.stringify({
          type: 'progress',
          timestamp: '2026-01-01T10:01:00Z',
          parentToolUseID: 'task1',
          requestId,
          data: {
            agentId: 'agent-replace',
            message: { message: { model: 'claude-haiku-4-5', usage } },
          },
        })
      const sessionPath = createSessionJSONL([
        ...makeSessionWithAgent('agent-replace'),
        progress('prog-1'),
        progress('prog-2'),
      ])
      createSubagentFile(sessionPath, 'agent-replace', [
        assistantWithUsage('sub-1', 'claude-haiku-4-5'),
        assistantWithUsage('sub-2', 'claude-haiku-4-5'),
      ])
      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')
      expect(result.tokensByModel['claude-haiku-4-5'].apiCalls).toBe(2)
      expect(result.tokensByModel['claude-haiku-4-5'].inputTokens).toBe(200)
    })
  })

  describe('request attribution', () => {
    const usage = { input_tokens: 10, output_tokens: 5 }

    it('copies attribution fields onto main and subagent request records', async () => {
      const sessionPath = createSessionJSONL([
        ...makeSessionWithAgent('agent-attr'),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:00Z',
          requestId: 'main-1',
          attributionSkill: 'example-skill',
          attributionPlugin: 'demo-plugin',
          message: { model: 'claude-opus-5-5', usage, content: [] },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:03:00Z',
          requestId: 'main-2',
          attributionSkill: '',
          message: { model: 'claude-opus-5-5', usage, content: [] },
        }),
      ])
      createSubagentFile(sessionPath, 'agent-attr', [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:04:00Z',
          requestId: 'sub-1',
          attributionMcpServer: 'test-mcp',
          attributionMcpTool: 'test-tool',
          message: { model: 'claude-haiku-4-5', usage, content: [] },
        }),
      ])
      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')
      const byId = new Map(result.requests.map((r) => [r.requestId, r]))
      expect(byId.get('main-1')).toMatchObject({ attributionSkill: 'example-skill', attributionPlugin: 'demo-plugin' })
      expect(byId.get('main-1')).not.toHaveProperty('attributionMcpServer')
      expect(byId.get('main-2')).not.toHaveProperty('attributionSkill')
      expect(byId.get('sub-1')).toMatchObject({
        source: 'subagent',
        attributionMcpServer: 'test-mcp',
        attributionMcpTool: 'test-tool',
      })
    })

    it('fills attribution from a later line of the same request', async () => {
      const line = (extra: object): string =>
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-01-01T10:02:00Z',
          requestId: 'req-x',
          message: { model: 'claude-opus-5-5', usage, content: [] },
          ...extra,
        })
      const sessionPath = createSessionJSONL([line({}), line({ attributionSkill: 'example-skill' })])
      const result = await parseDetail(sessionPath, 'test-session', '/test', 'test-project')
      expect(result.requests).toHaveLength(1)
      expect(result.requests[0].attributionSkill).toBe('example-skill')
    })
  })
})

describe('current Claude Code format compatibility', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-cc-compat-'))
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  function writeSession(lines: object[]): string {
    const filePath = path.join(tempDir, `s-${Math.random()}.jsonl`)
    fs.writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join('\n'), 'utf-8')
    return filePath
  }

  function userLine(extra: Record<string, unknown> = {}): object {
    return {
      parentUuid: null,
      isSidechain: false,
      type: 'user',
      message: { role: 'user', content: 'hello' },
      uuid: 'u1',
      timestamp: '2026-11-20T10:00:00.000Z',
      userType: 'external',
      cwd: '/tmp/proj',
      sessionId: 's1',
      version: '2.1.320',
      gitBranch: 'main',
      ...extra,
    }
  }

  const queueOp = {
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: '2026-11-20T10:00:01.000Z',
    sessionId: 's1',
    content: 'x',
  }

  function assistantLine(
    model: string,
    contextTokens: number,
    n: number,
    extra: Record<string, unknown> = {},
  ): object {
    return {
      parentUuid: 'u1',
      isSidechain: false,
      type: 'assistant',
      message: {
        model,
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: Math.max(0, contextTokens - 10),
          output_tokens: 50,
          service_tier: 'standard',
        },
      },
      requestId: `req_${n}`,
      uuid: `a${n}`,
      timestamp: `2026-11-20T10:00:${String(10 + n).padStart(2, '0')}.000Z`,
      sessionId: 's1',
      version: '2.1.320',
      ...extra,
    }
  }

  function syntheticLine(n: number): object {
    return {
      type: 'assistant',
      message: {
        model: '<synthetic>',
        role: 'assistant',
        content: [{ type: 'text', text: 'API Error' }],
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      uuid: `syn${n}`,
      timestamp: `2026-11-20T10:00:${String(10 + n).padStart(2, '0')}.000Z`,
      sessionId: 's1',
      isApiErrorMessage: true,
    }
  }

  async function summary(file: string) {
    return parseSummary(file, 's1', '/tmp/proj', 'proj', 0)
  }

  async function detail(file: string) {
    return parseDetail(file, 's1', '/tmp/proj', 'proj')
  }

  describe('repo and worktree', () => {
    it('groups a worktree session under its parent repo', async () => {
      const file = writeSession([userLine({ cwd: '/home/u/code/app/.claude/worktrees/fix-x-abc123/apps/web' })])
      expect(await summary(file)).toMatchObject({
        repoPath: '/home/u/code/app',
        repoName: 'app',
        worktree: 'fix-x-abc123',
      })
    })

    it('uses the cwd as the repo for a plain checkout', async () => {
      const file = writeSession([userLine({ cwd: '/home/u/code/my-app' })])
      expect(await summary(file)).toMatchObject({ repoPath: '/home/u/code/my-app', repoName: 'my-app', worktree: null })
    })

    it('falls back to the project path and name without a cwd', async () => {
      const file = writeSession([userLine({ cwd: undefined })])
      expect(await summary(file)).toMatchObject({ repoPath: '/tmp/proj', repoName: 'proj', worktree: null })
    })
  })

  describe('interactive detection', () => {
    it('treats claude-desktop session with queue-operation lines as interactive', async () => {
      const file = writeSession([
        queueOp,
        { type: 'custom-title', customTitle: 'Some title', sessionId: 's1' },
        userLine({ entrypoint: 'claude-desktop' }),
        assistantLine('claude-opus-5-5', 1000, 1, { entrypoint: 'claude-desktop' }),
      ])
      expect((await summary(file))?.isInteractive).toBe(true)
      expect((await detail(file)).isInteractive).toBe(true)
    })

    it('treats cli entrypoint as interactive', async () => {
      const file = writeSession([userLine({ entrypoint: 'cli' }), queueOp])
      expect((await summary(file))?.isInteractive).toBe(true)
      expect((await detail(file)).isInteractive).toBe(true)
    })

    it('treats sdk-* entrypoints as non-interactive', async () => {
      for (const entrypoint of ['sdk-cli', 'sdk-ts', 'sdk-py']) {
        const file = writeSession([userLine({ entrypoint })])
        expect((await summary(file))?.isInteractive).toBe(false)
        expect((await detail(file)).isInteractive).toBe(false)
      }
    })

    it('falls back to queue-operation rule for legacy files without entrypoint', async () => {
      const legacyQueued = writeSession([queueOp, userLine()])
      expect((await summary(legacyQueued))?.isInteractive).toBe(false)
      expect((await detail(legacyQueued)).isInteractive).toBe(false)

      const legacyPlain = writeSession([userLine()])
      expect((await summary(legacyPlain))?.isInteractive).toBe(true)
      expect((await detail(legacyPlain)).isInteractive).toBe(true)
    })
  })

  describe('<synthetic> model', () => {
    it('is excluded from summary model, models, tokensByModel and context model', async () => {
      const file = writeSession([
        userLine({ entrypoint: 'cli' }),
        syntheticLine(1),
        assistantLine('claude-opus-5-5', 5000, 2),
        syntheticLine(3),
      ])

      expect((await summary(file))?.model).toBe('claude-opus-5-5')

      const result = await detail(file)
      expect(result.models).toEqual(['claude-opus-5-5'])
      expect(Object.keys(result.tokensByModel)).toEqual(['claude-opus-5-5'])
      expect(result.contextWindow?.modelName).toBe('claude-opus-5-5')
      expect(result.contextWindow?.currentContextSize).toBe(5000)
      // Turns themselves are kept
      expect(result.turns.some((t) => t.model === '<synthetic>')).toBe(true)
    })
  })

  describe('1h cache writes', () => {
    function withCacheCreation(n: number, cacheCreation?: object): object {
      const line = assistantLine('claude-opus-5-5', 5000, n) as { message: { usage: object } }
      line.message.usage = {
        input_tokens: 10,
        cache_creation_input_tokens: 1000,
        cache_read_input_tokens: 4000,
        output_tokens: 50,
        ...(cacheCreation ? { cache_creation: cacheCreation } : {}),
      }
      return line
    }

    it('parses cache_creation.ephemeral_1h_input_tokens into totals and tokensByModel', async () => {
      const result = await detail(
        writeSession([
          userLine({ entrypoint: 'cli' }),
          withCacheCreation(1, { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1000 }),
          withCacheCreation(2, { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 600 }),
        ]),
      )
      expect(result.totalTokens.cacheCreationInputTokens).toBe(2000)
      expect(result.totalTokens.cacheCreation1hInputTokens).toBe(1600)
      expect(result.tokensByModel['claude-opus-5-5'].cacheCreation1hInputTokens).toBe(1600)
    })

    it('leaves the 1h field unset for legacy lines without cache_creation', async () => {
      const result = await detail(
        writeSession([userLine({ entrypoint: 'cli' }), withCacheCreation(1)]),
      )
      expect(result.totalTokens.cacheCreationInputTokens).toBe(1000)
      expect(result.totalTokens.cacheCreation1hInputTokens ?? 0).toBe(0)
      expect(result.tokensByModel['claude-opus-5-5'].cacheCreation1hInputTokens ?? 0).toBe(0)
    })
  })

  describe('context window limit', () => {
    async function contextFor(lines: object[]) {
      return (await detail(writeSession([userLine({ entrypoint: 'cli' }), ...lines])))
        .contextWindow
    }

    it('uses 1M for claude-opus-5-5', async () => {
      const cw = await contextFor([assistantLine('claude-opus-5-5', 50_000, 1)])
      expect(cw?.contextLimit).toBe(1_000_000)
    })

    it('uses 1M for 4.6+ and 5.x families', async () => {
      for (const model of [
        'claude-sonnet-4-6',
        'claude-opus-4-7',
        'claude-opus-4-8',
        'claude-sonnet-5-5',
        'claude-haiku-5-5',
        'claude-fable-5-2',
        'claude-mythos-preview',
      ]) {
        const cw = await contextFor([assistantLine(model, 50_000, 1)])
        expect(cw?.contextLimit, model).toBe(1_000_000)
      }
    })

    it('uses 200k for claude-haiku-4-5 and older models', async () => {
      for (const model of [
        'claude-haiku-4-5-20251001',
        'claude-sonnet-4-5',
        'claude-opus-4-1',
        'claude-sonnet-4-20250514',
        'claude-3-5-sonnet-20241022',
        'some-unknown-model',
      ]) {
        const cw = await contextFor([assistantLine(model, 50_000, 1)])
        expect(cw?.contextLimit, model).toBe(200_000)
      }
    })

    it('forces 1M for [1m] suffix', async () => {
      const cw = await contextFor([assistantLine('claude-sonnet-4-5[1m]', 50_000, 1)])
      expect(cw?.contextLimit).toBe(1_000_000)
    })

    it('bumps to 1M when observed context exceeds the looked-up limit', async () => {
      const cw = await contextFor([
        assistantLine('claude-sonnet-4-5', 50_000, 1),
        assistantLine('claude-sonnet-4-5', 254_000, 2),
      ])
      expect(cw?.contextLimit).toBe(1_000_000)
    })

    it('uses the model of the last assistant message with usage', async () => {
      const cw = await contextFor([
        assistantLine('claude-haiku-4-5', 10_000, 1),
        assistantLine('claude-opus-5-5', 20_000, 2),
        syntheticLine(3),
      ])
      expect(cw?.modelName).toBe('claude-opus-5-5')
      expect(cw?.contextLimit).toBe(1_000_000)
    })
  })
})

describe('request records (audit item 1)', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-request-records-'))
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  const MODEL = 'claude-opus-5-5'

  function writeSession(lines: object[]): string {
    const filePath = path.join(tempDir, `session-${Math.random().toString(36).slice(2)}.jsonl`)
    fs.writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join('\n'), 'utf-8')
    return filePath
  }

  function writeSubagent(sessionPath: string, agentId: string, lines: object[]): void {
    const dir = path.join(sessionPath.replace(/\.jsonl$/, ''), 'subagents')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, `agent-${agentId}.jsonl`),
      lines.map((l) => JSON.stringify(l)).join('\n'),
      'utf-8',
    )
  }

  function assistant(
    requestId: string,
    timestamp: string,
    usage: Record<string, unknown>,
    model = MODEL,
  ): object {
    return {
      type: 'assistant',
      timestamp,
      requestId,
      message: { model, content: [{ type: 'text', text: 'ok' }], usage },
    }
  }

  const dispatchLine = {
    type: 'assistant',
    timestamp: '2026-01-01T10:00:00Z',
    requestId: 'req-dispatch',
    message: {
      model: MODEL,
      content: [
        { type: 'tool_use', name: 'Task', id: 'task1', input: { subagent_type: 'worker', description: 'Do work' } },
      ],
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  }

  async function detailOf(lines: object[], subagents: Record<string, object[]> = {}) {
    const file = writeSession(lines)
    for (const [id, l] of Object.entries(subagents)) writeSubagent(file, id, l)
    return parseDetail(file, 'sess', '/proj', 'proj')
  }

  it('keeps the largest-output usage and the first timestamp for a repeated main requestId', async () => {
    const d = await detailOf([
      assistant('req-1', '2026-01-01T10:00:00Z', { input_tokens: 10, output_tokens: 5 }),
      assistant('req-1', '2026-01-01T10:00:05Z', { input_tokens: 10, output_tokens: 120 }),
    ])

    expect(d.requests).toHaveLength(1)
    expect(d.requests[0]).toMatchObject({
      requestId: 'req-1',
      timestamp: '2026-01-01T10:00:00Z',
      model: MODEL,
      source: 'main',
    })
    expect(d.requests[0].usage.outputTokens).toBe(120)
    expect(d.tokensByModel[MODEL].outputTokens).toBe(120)
    expect(d.tokensByModel[MODEL].apiCalls).toBe(1)
    expect(d.totalTokens.outputTokens).toBe(120)
  })

  it('keeps the largest-output usage for a matched subagent requestId', async () => {
    const d = await detailOf(
      [
        dispatchLine,
        {
          type: 'progress',
          timestamp: '2026-01-01T10:01:00Z',
          parentToolUseID: 'task1',
          data: { agentId: 'abc123' },
        },
      ],
      {
        abc123: [
          assistant('sub-1', '2026-01-01T10:02:00Z', { input_tokens: 7, output_tokens: 5 }),
          assistant('sub-1', '2026-01-01T10:02:03Z', { input_tokens: 7, output_tokens: 90 }),
        ],
      },
    )

    const sub = d.requests.filter((r) => r.requestId === 'sub-1')
    expect(sub).toHaveLength(1)
    expect(sub[0]).toMatchObject({ source: 'subagent', agentId: 'abc123', timestamp: '2026-01-01T10:02:00Z' })
    expect(sub[0].usage.outputTokens).toBe(90)
    // dispatch line (1) + subagent (90), subagent counted once
    expect(d.tokensByModel[MODEL].outputTokens).toBe(91)
    expect(d.tokensByModel[MODEL].apiCalls).toBe(2)
  })

  it('records an orphan subagent file with its agent id and largest output', async () => {
    const d = await detailOf([assistant('req-main', '2026-01-01T10:00:00Z', { output_tokens: 1 })], {
      orphan9: [
        assistant('orph-1', '2026-01-01T10:05:00Z', { output_tokens: 3 }),
        assistant('orph-1', '2026-01-01T10:05:02Z', { output_tokens: 40 }),
      ],
    })

    const orph = d.requests.filter((r) => r.requestId === 'orph-1')
    expect(orph).toHaveLength(1)
    expect(orph[0]).toMatchObject({ source: 'subagent', agentId: 'orphan9' })
    expect(orph[0].usage.outputTokens).toBe(40)
    expect(d.tokensByModel[MODEL].outputTokens).toBe(41)
  })

  it('captures speed, service tier, geo, server tool use and the 5m/1h cache split', async () => {
    const d = await detailOf([
      assistant('req-new', '2026-01-01T10:00:00Z', {
        input_tokens: 1,
        output_tokens: 2,
        cache_creation_input_tokens: 100,
        cache_creation: { ephemeral_5m_input_tokens: 30, ephemeral_1h_input_tokens: 70 },
        server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 },
        speed: 'fast',
        service_tier: 'standard',
        inference_geo: 'us',
      }),
      assistant('req-legacy', '2026-01-01T10:01:00Z', { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 50 }),
    ])

    const byId = Object.fromEntries(d.requests.map((r) => [r.requestId, r.usage]))
    expect(byId['req-new']).toMatchObject({
      cacheCreationInputTokens: 100,
      cacheCreation5mInputTokens: 30,
      cacheCreation1hInputTokens: 70,
      webSearchRequests: 2,
      webFetchRequests: 1,
      speed: 'fast',
      serviceTier: 'standard',
      inferenceGeo: 'us',
    })
    expect(byId['req-legacy']).toMatchObject({
      cacheCreationInputTokens: 50,
      cacheCreation5mInputTokens: 50,
      cacheCreation1hInputTokens: 0,
      webSearchRequests: 0,
      webFetchRequests: 0,
    })
    expect(byId['req-legacy'].speed).toBeUndefined()
  })

  it('skips <synthetic> lines and sorts main and subagent records by timestamp', async () => {
    const d = await detailOf(
      [
        assistant('req-late', '2026-01-01T10:10:00Z', { output_tokens: 1 }),
        assistant('req-synth', '2026-01-01T10:00:30Z', { output_tokens: 1 }, '<synthetic>'),
        assistant('req-early', '2026-01-01T10:00:00Z', { output_tokens: 1 }),
      ],
      { sortagent: [assistant('sub-mid', '2026-01-01T10:05:00Z', { output_tokens: 1 })] },
    )

    expect(d.requests.map((r) => r.requestId)).toEqual(['req-early', 'sub-mid', 'req-late'])
  })
})
