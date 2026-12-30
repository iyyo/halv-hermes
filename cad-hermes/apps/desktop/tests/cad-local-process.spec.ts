import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'

const commands = vi.hoisted(() => ({ spawn: vi.fn(), deliver: vi.fn() }))
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: commands.spawn,
}))
vi.mock('../src/cad-local-delivery.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-local-delivery.ts')>(), deliverLocalDrawing: commands.deliver,
}))
vi.mock('../src/cad-request-log.ts', () => ({ logCadRequest: vi.fn() }))

import { createLocalCadChannel } from '../src/cad-local-drawing.ts'

it('delivers both files through the chat entry without starting an editor', async () => {
  const progress = vi.fn()
  const complete = vi.fn()
  const requestId = '2ab08a91-cd33-483e-a768-d720a8263c61'
  const dwgPath = 'C:/Documents/HALV-CAD-abc/安装板.dwg'
  const pdfPath = 'C:/Documents/HALV-CAD-abc/安装板.pdf'
  commands.deliver.mockResolvedValue({ dwgPath, pdfPath })
  const channel = createLocalCadChannel('C:/Documents', 'deliver_drawing.py', progress, complete)
  const preview = vi.fn()
  const response = await new Promise((resolve) => {
    const receive = channel.attach({ connected: true, send(message) {
      if (message && typeof message === 'object' && 'type' in message && message.type === 'halv-cad-preview-file') preview(message)
      else resolve(message)
      return true
    }, kill: vi.fn() },
    { fail: vi.fn(), stopping: () => false })
    receive({ type: 'halv-cad-local', requestId, sessionId: 'session',
      input: JSON.stringify({ title: '安装板', version: 1, units: 'mm',
        entities: [{ type: 'circle', center: [0, 0], radius: 10 }] }) })
  })
  expect(commands.spawn).not.toHaveBeenCalled()
  expect(preview).toHaveBeenCalledExactlyOnceWith({ type: 'halv-cad-preview-file', path: pdfPath })
  expect(commands.deliver.mock.calls[0]![0]).not.toHaveProperty('draw')
  const published = commands.deliver.mock.calls[0]![0] as { input: string }
  const inputHash = createHash('sha256').update(JSON.stringify({ drawing: JSON.parse(published.input) as unknown })).digest('hex')
  expect(complete).toHaveBeenCalledWith('session', requestId, { dwgPath, pdfPath, inputHash }, 'DWG 已生成并回读校验。')
  expect(response).toEqual({ type: 'halv-cad-local', requestId, value: `已回读校验图元坐标、图层和标注\nDWG: ${dwgPath}\nPDF: ${pdfPath}` })
})
