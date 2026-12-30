/** Exercise the real tool registry, Session log, and local drawing channel without exporting files. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { DraftAdapter } from './cad-draft-adapter.fixture.ts'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as askUser from '@deepseek-ai/dsh-tool-ask-user'
import { UserQuestionService, type AskUserQuestionAnswerItem } from '@deepseek-ai/dsh-user-questions'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, onTestFinished, vi } from 'vitest'
import { installDrawingRoute } from '../src/cad-draft-routing.ts'
import { registerCadDraftTool } from '../src/cad-draft-tool.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'
import { createLocalCadChannel } from '../../desktop/src/cad-local-drawing.ts'
import type { LocalDrawingFiles } from '../../desktop/src/cad-local-delivery.ts'

vi.mock('../src/cad-local-request.ts', () => ({ requestLocalCad: vi.fn() }))
vi.mock('../../desktop/src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))
vi.mock(import('../../desktop/src/cad-local-delivery.ts'), async importOriginal => ({
  ...await importOriginal(),
  deliverLocalDrawing: async () => ({ dwgPath: 'test.dwg', pdfPath: 'test.pdf', live: false }),
}))

export async function conversation(answer?: AskUserQuestionAnswerItem) {
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    vi.unstubAllEnvs()
    vi.mocked(requestLocalCad).mockReset()
  })
  vi.stubEnv('HALV_DESKTOP_DRAFT_DISABLED_FILE', '')
  await mountAgentLoopTestDependencies(ctx)
  const adapter = new DraftAdapter()
  if (answer) {
    await ctx.plugin(UserQuestionService)
    await ctx.plugin(askUser)
    ctx.on('user-questions/request', async (event) => {
      adapter.detail = event.questions[0]?.detail
      return { answers: [answer] }
    })
  }
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.provide('workspaceFiles', { hostFiles: { register: vi.fn() } } as never)
  registerCadDraftTool(ctx)
  installDrawingRoute(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  const sessionId = brandString<SessionId>(randomUUID())
  const agent = await harness.create(sessionId, { provider: 'mock', model: 'mock' })
  const saved = new Map<string, LocalDrawingFiles>()
  const channel = createLocalCadChannel('', '', vi.fn(), (session, id, files) => {
    expect(session).toBe(sessionId)
    saved.set(id, files)
  }, undefined, undefined, undefined, undefined, undefined, undefined,
  async (session, id) => session === sessionId ? saved.get(id) : undefined)
  vi.mocked(requestLocalCad).mockImplementation((input, _signal, session) => new Promise((resolve, reject) => {
    const requestId = randomUUID()
    const receive = channel.attach({
      connected: true, kill: vi.fn(),
      send(message) {
        if (message && typeof message === 'object' && 'requestId' in message && message.requestId === requestId) {
          if ('value' in message && typeof message.value === 'string') resolve(message.value)
          else reject(new Error(JSON.stringify(message)))
        }
        return true
      },
    }, { stopping: () => false, fail: reject })
    receive({ type: 'halv-cad-local', operation: 'draw', input, sessionId: session, requestId })
  }))
  async function submit(text: string | UserMessage['content'], ...calls: object[]) {
    const start = agent.session.seq
    adapter.calls = calls
    const content: UserMessage['content'] = typeof text === 'string' ? [{ type: 'text', text }] : text
    agent.followup(createUserMessage({ source: { kind: 'user' }, content }))
    await agent.whenIdle()
    const events = await agent.session.readEvents(start)
    expect(events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
    const reminders = events.filter(event => event.type === 'user/message')
      .filter(event => event.data.source.kind === 'cad-draft-route')
    const results = events.filter(event => event.type === 'tool/result')
    return {
      reminder: reminders.flatMap(event => event.data.content).map(block => block.type === 'text' ? block.text : '').join(''),
      errors: results.map(event => event.data.error?.code),
      output: results.flatMap(event => event.data.message.content).map(block => block.type === 'text' ? block.text : '').join(''),
    }
  }
  return { submit, saved, adapter, sessionId }
}
