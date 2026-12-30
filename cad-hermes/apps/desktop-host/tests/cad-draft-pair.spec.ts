import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, vi } from 'vitest'
import { conversation } from './cad-draft-conversation.fixture.ts'
import { manifest } from './cad-draft-adapter.fixture.ts'
import { pairedReview } from '../src/cad-draft-pair.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

function file(name: string, hash: string) {
  const attachmentId = brandString<AttachmentId>('sha256:' + hash)
  return { type: 'file' as const, attachment: { name, attachmentId, bytes: 1024 } }
}
const digest = 'a'.repeat(64)
const pdfDigest = 'b'.repeat(64)
const drawing = file('产品图.dxf', digest)
const pdf = file('图签.pdf', pdfDigest)
const text = (value: string) => ({ type: 'text' as const, text: value })

it.each(['不要对比图纸', '对比图纸后改孔数为6', '生成对比图纸', '按图绘制法兰', '把孔数改为6', '还原 PDF'])(
  '不把其他意图识别为配对审阅：%s', (command) => {
    expect(pairedReview([drawing, pdf, text(command)])).toBeUndefined()
  })

it('单附件和无 CAD 的附件保留原路由', () => {
  for (const files of [[drawing], [pdf], [file('示意.png', digest), pdf], [drawing, file('另图.dwg', pdfDigest)]]) {
    expect(pairedReview([...files, text('对比图纸')])).toBeUndefined()
  }
})

it('配对核对和随后改孔均不能复用此前交付的法兰', async () => {
  const { submit, saved, sessionId } = await conversation()
  const flange = { units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeCount: 4,
    holeDiameter: 18, startAngleDegrees: 0, direction: 'counterclockwise' }
  await submit('画法兰端视图，单位mm，外径200，内孔100，4×Ø18均布，PCD150，首孔0°，逆时针', manifest({ flange }))
  const [parentId] = saved.keys()
  expect(parentId).toBeTruthy()
  const ipc = vi.mocked(requestLocalCad)
  ipc.mockClear().mockResolvedValueOnce(JSON.stringify({
    panel: 'pair', conflicts: 0, pending: 0, views: 0, dimensions: 0, incomplete: false,
  }))
  const edit = manifest({ flange: { parentId, holeCount: 6 } })
  const reviewed = await submit([pdf, text('核对这两份图纸的图号、版次和尺寸'), drawing], edit)
  expect(reviewed.reminder).toContain('原图审阅')
  expect(reviewed.reminder).not.toContain(String(parentId))
  await submit('再把孔数改为6', edit)
  const blocked = await submit([drawing, pdf, text('把法兰孔数改为6')], edit)
  expect(blocked.reminder).toContain('只上传一份')
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest, pdfDigest }),
    expect.any(AbortSignal), sessionId, 'review-upload')
  expect(saved.size).toBe(1)
})
