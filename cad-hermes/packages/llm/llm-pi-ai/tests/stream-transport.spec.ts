import { expect, it } from 'vitest'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { mapStopReason } from '../src/stream.ts'

it.each([
  ['Error reading response: malformed server-sent event JSON.', 'TRANSPORT'],
  ['MALFORMED_FUNCTION_CALL', 'PI_AI_ERROR'],
  ['Unexpected token in tool arguments JSON', 'PI_AI_ERROR'],
])('classifies %s at the correct failure boundary', (errorMessage, code) => {
  const message: AssistantMessage = {
    role: 'assistant', content: [], api: 'openai-completions', provider: 'halv-managed', model: 'test',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'error', errorMessage, timestamp: 0,
  }
  const result = mapStopReason(message)
  expect(result).toMatchObject({ kind: 'error', failure: { code, message: errorMessage } })
  if (result.kind === 'error' && code === 'TRANSPORT') {
    const policy = resolveRetryPolicy(undefined, 'test.retryPolicy')
    expect(policy.mode).toBe('normal')
    if (policy.mode === 'normal') {
      expect(policy.retryableCodes).toContain(result.failure.code)
      expect(policy.maxRetries).toBeGreaterThan(0)
    }
  }
})
