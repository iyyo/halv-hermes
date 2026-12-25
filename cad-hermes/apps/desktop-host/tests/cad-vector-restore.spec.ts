import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { expect, it } from 'vitest'
import { selectDrawingPdf } from '../src/cad-vector-restore.ts'

const first: FileAttachmentRef = { name: 'first.pdf', attachmentId: `sha256:${'11111111'.repeat(8)}`, bytes: 100 }
const second: FileAttachmentRef = { name: 'second.pdf', attachmentId: `sha256:${'22222222'.repeat(8)}`, bytes: 200 }

function session(events: unknown[]) {
  return { snapshotEvents: () => events } as never
}

function upload(file: FileAttachmentRef) {
  return { type: 'user/message', data: { content: [{ type: 'file', attachment: file }] } }
}

it('selects only a unique PDF from the current turn unless the user identifies a historical file', () => {
  const current = session([{ type: 'turn/start' }, upload(first), { type: 'turn/start' }, upload(second)])
  expect(selectDrawingPdf(current)).toBe(second)
  expect(selectDrawingPdf(current, 'first.pdf')).toBe(first)
  expect(selectDrawingPdf(current, undefined, '22222222')).toBe(second)
})

it('rejects missing and ambiguous current-turn PDFs instead of choosing older uploads', () => {
  const withoutCurrentPdf = session([{ type: 'turn/start' }, upload(first), { type: 'turn/start' }])
  expect(() => selectDrawingPdf(withoutCurrentPdf)).toThrow(ToolArgsError)

  const ambiguous = session([{ type: 'turn/start' }, upload(first), upload(second)])
  expect(() => selectDrawingPdf(ambiguous)).toThrow(ToolArgsError)
})

it('requires the user-provided filename to identify the intended historical PDF', () => {
  const previousAndCurrent = session([{ type: 'turn/start' }, upload(first), { type: 'turn/start' }, upload(second)])
  expect(() => selectDrawingPdf(previousAndCurrent, 'missing.pdf')).toThrow(ToolArgsError)
})
