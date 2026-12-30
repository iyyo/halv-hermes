import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { cadDraftToolName } from '../src/cad-draft-tool.ts'

export function manifest(input: object) {
  return { kind: 'manifest', input: JSON.stringify(input) }
}

export class DraftAdapter extends LlmAdapter {
  detail: string | undefined
  calls: object[] = []
  question?: object
  readonly requests: GenerateOptions[] = []

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const name = this.question ? 'ask_user_question' : cadDraftToolName
    const pending = this.question ? [this.question] : this.calls.splice(0)
    delete this.question
    for (const [index, args] of pending.entries()) {
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'block-end', index, block: {
        type: 'tool-call', id: brandString<ToolCallId>(randomUUID()), name, arguments: JSON.stringify(args),
      } }
    }
    if (pending.length) {
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '完成' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
