import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { precisionImage } from '../src/cad-precision-image.ts'

const reference = new URL('../../../../.codex/valve-references-20261227/UC_001_07_04.pdf', import.meta.url)
const windows = process.platform === 'win32'

function twoPages() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources << >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 300] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 6000 12000] >>',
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

it('rejects invalid page numbers and empty input before rendering', async () => {
  for (const page of [0, -1, 1.5, NaN, Infinity, 2 ** 31]) {
    await expect(precisionImage(twoPages(), page)).rejects.toThrow('页码无效')
  }
  await expect(precisionImage(Buffer.alloc(0), 1)).rejects.toThrow('为空')
})

it.runIf(windows)('selects the second page and bounds a large portrait drawing', async () => {
  const { width, height } = await precisionImage(twoPages(), 2)
  expect(height).toBeLessThanOrEqual(2048)
  expect(width / height).toBeCloseTo(0.5)
}, 20_000)

it.runIf(windows)('rejects a page beyond the document', async () => {
  await expect(precisionImage(twoPages(), 3)).rejects.toThrow('页码超出范围')
}, 20_000)

it.runIf(windows && existsSync(reference))('decodes the real F04 drawing as a nonblank PNG', async () => {
  const image = await precisionImage(await readFile(reference), 1)
  expect(image.mediaType).toBe('image/png')
  expect(image.width).toBeLessThanOrEqual(2048)
  expect(image.width / image.height).toBeCloseTo(Math.SQRT2)
  const png = sharp(Buffer.from(image.data, 'base64'))
  expect(await png.metadata()).toMatchObject({ format: 'png', width: image.width, height: image.height })
  const pixels = await png.flatten({ background: 'white' }).greyscale().raw().toBuffer()
  expect(pixels.some(value => value < 100)).toBe(true)
  expect(pixels.some(value => value > 240)).toBe(true)
}, 20_000)
