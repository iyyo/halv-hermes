import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { collectCadHistory } from '../src/cad-history.ts'

it('ignores queued copies and collects only original attachments and CAD tool deliveries per turn', () => {
  const file = (name: string) => ({
    source: { kind: 'user' }, content: [{ type: 'file', attachment: { name, attachmentId: name } }],
  })
  const first = file('总装图.pdf')
  const second = file('小样图.pdf')
  const register = vi.fn()
  const ctx = {
    attachments: { fileHostPath: ({ name }: { name: string }) => join(tmpdir(), name) },
    workspaceFiles: { hostFiles: { register } },
  }
  const dwgPath = join(tmpdir(), 'HALV-CAD-abc', '总装图.dwg')
  const pdfPath = join(tmpdir(), 'HALV-CAD-abc', '总装图.pdf')
  const message = (toolCallId: string) => ({
    toolCallId, content: [{ type: 'text', text: ['DWG: ' + dwgPath, 'PDF: ' + pdfPath].join('\n') }],
  })
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: first },
    { type: 'tool/call', data: { name: 'halv_restore_cad_pdf', callId: 'a' } },
    { type: 'tool/result', data: { message: message('a') } },
    { type: 'agent/inbox/spliced', data: { inserted: [second] } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', data: second },
    { type: 'tool/call', data: { name: 'other', callId: 'b' } },
    { type: 'tool/result', data: { message: message('b') } },
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'user/message', data: file('法兰.DXF') },
  ]
  const history = collectCadHistory(ctx as never, events as never)
  expect(history.uploads.map(row => [row.turn, row.name])).toEqual([[1, '总装图.pdf'], [2, '小样图.pdf'], [3, '法兰.DXF']])
  expect(register).toHaveBeenCalledTimes(3)
  expect(history.drawings).toEqual([{ turn: 1, dwgPath, pdfPath }])
})
