import { execFile } from 'node:child_process'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { precisionImage } from '../src/cad-precision-image.ts'

vi.mock('node:child_process', async (importOriginal) => {
  const child = await importOriginal<typeof import('node:child_process')>()
  return { ...child, execFile: vi.fn(child.execFile) }
})

const windows = it.runIf(process.platform === 'win32')

// The only ink is a square centred on PDF point (120, 120).
function drawing(boxes: string, rotation: number) {
  const ink = '115 115 10 10 re f\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << >> >>',
    `<< /Type /Page /Parent 2 0 R ${boxes} /Rotate ${rotation} /Contents 4 0 R >>`,
    `<< /Length ${ink.length} >>\nstream\n${ink}endstream`,
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = String(pdf.length).padStart(10, '0')
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset + ' 00000 n \n'
  })
  const xref = pdf.length
  pdf += 'xref\n0 5\n0000000000 65535 f \n' + offsets.join('')
  return Buffer.from(pdf + `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
}

windows.each([
  { angle: 0, x: 0.2, y: 0.7 },
  { angle: 90, x: 0.3, y: 0.2 },
  { angle: 180, x: 0.8, y: 0.3 },
  { angle: -90, x: 0.7, y: 0.8 },
])('keeps the raw crop origin and dimensions at $angle degrees while the PNG rotates', async ({ angle, x, y }) => {
  const pdf = drawing('/MediaBox [10 15 600 450] /CropBox [20 30 520 330]', angle)
  vi.mocked(execFile).mockClear()
  const [preview, draft, second] = await Promise.all([
    precisionImage(pdf, 1), precisionImage(pdf, 1, true), precisionImage(Buffer.from(pdf), 1, true),
  ])
  expect(execFile).toHaveBeenCalledTimes(1)
  expect(preview).not.toHaveProperty('frame')
  const { frame, ...png } = draft
  expect(png).toEqual(preview)
  expect(frame).toEqual({ left: 20, bottom: 30, width: 500, height: 300, rotation: (angle + 360) % 360 })
  expect(second.frame).toEqual(frame)
  expect(second.frame).not.toBe(frame)
  const pixel = await sharp(Buffer.from(png.data, 'base64')).extract({
    left: Math.floor(x * png.width), top: Math.floor(y * png.height), width: 1, height: 1,
  }).flatten({ background: 'white' }).greyscale().raw().toBuffer()
  expect(pixel[0]).toBeLessThan(20)
}, 20_000)

windows.each([
  { boxes: '/MediaBox [-30 -45 570 355]', left: -30, bottom: -45, width: 600, height: 400 },
  { boxes: '/MediaBox [40 15 610 335] /CropBox [10 30 510 390]', left: 40, bottom: 30, width: 470, height: 305 },
])('uses the rendered intersection for $boxes', async ({ boxes, ...expected }) => {
  const pdf = drawing(boxes, 0)
  const [draft, preview] = await Promise.all([precisionImage(pdf, 1, true), precisionImage(pdf, 1, false)])
  expect(draft.frame).toEqual({ ...expected, rotation: 0 })
  expect(draft.width / draft.height).toBeCloseTo(expected.width / expected.height, 2)
  expect(preview).not.toHaveProperty('frame')
  expect(preview.data).toBe(draft.data)
}, 20_000)
