/** Main-process client for the version-bound drawing model. */
import type { CadManagementAccess } from './cad-management.ts'
import type { FlangeRecipe } from './cad-flange.ts'
import { flangeReviewToolId, reviewManagedFlange } from '@deepseek-ai/dsh-desktop-host/cad-draft-tool'

export interface DrawingBinding {
  profileVersion: number
  review?: (recipe: FlangeRecipe, signal: AbortSignal) => Promise<void>
}

export interface DrawingPlanner {
  bind(jobId: string, signal: AbortSignal): Promise<DrawingBinding>
  plan(jobId: string, recipe: Partial<FlangeRecipe>, signal: AbortSignal, onText: (text: string) => void): Promise<{ proposal: unknown; message: string }>
}

/** Create the drawing planner with credentials supplied by the desktop host. */
export function createDrawingPlanner(access: () => Promise<CadManagementAccess>, clientVersion: () => string): DrawingPlanner {
  async function post(path: string, body: object, signal: AbortSignal, jobId?: string) {
    const { origin, key, device } = await access()
    return fetch(new URL(path, origin), {
      method: 'POST', redirect: 'error', signal, body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-cad-desktop-key': key, 'x-cad-desktop-device': device,
        ...(jobId ? { 'x-cad-job-id': jobId, accept: 'text/event-stream' } : {}) },
    })
  }
  return {
    async bind(jobId, signal) {
      const response = await post('/cad/desktop/drawing-jobs', {
        jobId, clientVersion: clientVersion().split(/[+-]/, 1)[0], supportedProtocolVersions: [1],
      }, signal)
      if (!response.ok) throw new Error(`cad_binding_rejected_${response.status}`)
      const result = await response.json()
      const version = result?.data?.profileVersion
      const toolIds: unknown = result?.data?.toolIds
      if (result?.code !== 200 || result.data?.protocolVersion !== 1 || !Number.isSafeInteger(version) || version < 1 ||
          !Array.isArray(toolIds) || toolIds.length > 1 || toolIds.some(id => id !== flangeReviewToolId)) {
        throw new Error('invalid_cad_binding')
      }
      const binding: DrawingBinding = { profileVersion: version }
      if (toolIds.includes(flangeReviewToolId)) {
        binding.review = async (recipe, reviewSignal) => reviewManagedFlange(await access(), jobId, recipe, reviewSignal)
      }
      return binding
    },
    async plan(jobId, recipe, signal, onText) {
      const name = 'propose_flange_dimensions'
      const response = await post('/cad/desktop/v1/chat/completions', {
        stream: true, messages: [
          { role: 'system', content: 'Use the supplied flange dimensions exactly. Omit missing values. Never infer sizes.' },
          { role: 'user', content: JSON.stringify(recipe) },
        ],
        tool_choice: { type: 'function', function: { name } },
        tools: [{ type: 'function', function: { name, description: 'Propose flange dimensions in millimeters', parameters: {
          type: 'object', additionalProperties: false, properties: {
            units: { enum: ['mm'] }, direction: { enum: ['clockwise', 'counterclockwise'] },
            outerDiameter: { type: 'number' }, boreDiameter: { type: 'number' }, holeCount: { type: 'integer' },
            holeDiameter: { type: 'number' }, pitchDiameter: { type: 'number' }, startAngleDegrees: { type: 'number' },
          },
        } } }],
      }, signal, jobId)
      if (!response.ok) throw new Error(`cad_planning_rejected_${response.status}`)
      if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) throw new Error('invalid_cad_stream')
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let pending = ''
      let args = ''
      let toolName = ''
      let message = ''
      let finished = false
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) throw new Error('cad_stream_interrupted')
          pending += value
          if (pending.length + args.length + toolName.length + message.length > 65_536) throw new Error('cad_stream_too_large')
          const frames = pending.split(/\r?\n\r?\n/)
          pending = frames.pop() ?? ''
          for (const frame of frames) {
            const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
            if (!data) continue
            if (data === '[DONE]') {
              if (!finished || toolName !== name) throw new Error('cad_stream_interrupted')
              if (args.length + message.length > 65_536) throw new Error('cad_stream_too_large')
              const proposal: unknown = JSON.parse(args)
              return { proposal, message }
            }
            const event = JSON.parse(data)
            if (event.error) throw new Error('cad_model_failed')
            const choice = event.choices?.[0]
            if (typeof choice?.delta?.content === 'string') {
              message += choice.delta.content
              onText(choice.delta.content)
            }
            for (const call of choice?.delta?.tool_calls ?? []) {
              if (finished || call.index !== 0) throw new Error('invalid_cad_tool_call')
              if (typeof call.function?.name === 'string') toolName += call.function.name
              if (typeof call.function?.arguments === 'string') args += call.function.arguments
            }
            if (choice?.finish_reason != null) finished = choice.finish_reason === 'tool_calls'
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined)
      }
    },
  }
}
