import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { validateCadRestoreResult } from '../src/cad-restore-result.ts'

let root: string | undefined
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function outputPair() {
  root = await mkdtemp(join(tmpdir(), 'halv-restore-result-'))
  const folder = join(root, 'HALV-CAD-a1b2c3')
  await mkdir(folder)
  const dwgPath = join(folder, 'restored.dwg')
  const pdfPath = join(folder, 'restored.pdf')
  await writeFile(dwgPath, Buffer.concat([Buffer.from('AC1032'), Buffer.alloc(1024)]))
  await writeFile(pdfPath, Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(1024)]))
  return { dwgPath, pdfPath, summary: '已生成并回读检查。' }
}

it('accepts a validated local DWG/PDF pair and preserves its summary', async () => {
  const input = await outputPair()

  await expect(validateCadRestoreResult(root!, input)).resolves.toEqual(input)
})

it('rejects outputs outside the HALV-CAD drawing root', async () => {
  const input = await outputPair()
  const outside = join(root!, 'restored.dwg')
  await writeFile(outside, Buffer.concat([Buffer.from('AC1032'), Buffer.alloc(1024)]))

  await expect(validateCadRestoreResult(root!, { ...input, dwgPath: outside })).rejects.toThrow('不属于本机输出目录')
})

it('rejects mismatched output folders and incorrect file signatures', async () => {
  const input = await outputPair()
  const otherFolder = join(root!, 'HALV-CAD-ffffff')
  await mkdir(otherFolder)
  const otherPdf = join(otherFolder, 'restored.pdf')
  await writeFile(otherPdf, Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(1024)]))
  await expect(validateCadRestoreResult(root!, { ...input, pdfPath: otherPdf })).rejects.toThrow('不属于本机输出目录')

  await writeFile(input.dwgPath, Buffer.concat([Buffer.from('notdwg'), Buffer.alloc(1024)]))
  await expect(validateCadRestoreResult(root!, input)).rejects.toThrow('文件校验失败')
})

it('rejects malformed requests before reading output paths', async () => {
  await expect(validateCadRestoreResult(tmpdir(), { dwgPath: 'x', pdfPath: 'y', summary: 'ok', extra: true }))
    .rejects.toThrow()
})
