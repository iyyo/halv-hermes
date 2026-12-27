import { open, realpath, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative } from 'node:path'
import { z } from 'zod'
import type { DrawingRoot } from './cad-output-folder.ts'

const resultInput = z.strictObject({
  dwgPath: z.string().min(1).max(4096),
  pdfPath: z.string().min(1).max(4096),
  summary: z.string().min(1).max(2000),
})

async function header(path: string, length: number): Promise<string> {
  const file = await open(path, 'r')
  try {
    const bytes = Buffer.alloc(length)
    const { bytesRead } = await file.read(bytes, 0, length, 0)
    if (bytesRead !== length) throw new Error('CAD 还原文件内容不完整。')
    return bytes.toString('latin1')
  } finally {
    await file.close()
  }
}

/** Validate the canonical delivery location and bytes before exposing a saved drawing. */
export async function validateLocalDwg(root: DrawingRoot, path: string): Promise<string> {
  if (!isAbsolute(path) || extname(path).toLowerCase() !== '.dwg') throw new Error('CAD 还原结果路径或格式无效。')
  if (typeof root === 'string' && !isAbsolute(root)) throw new Error('本机图纸输出目录无效。')
  const canonicalRoot = typeof root === 'string' ? await realpath(root) : await root.rootForFile(path)
  const dwgPath = await realpath(path)
  const relativeFolder = relative(canonicalRoot, dirname(dwgPath))
  if (!/^HALV-CAD-[a-zA-Z0-9]+$/u.test(relativeFolder) || extname(dwgPath).toLowerCase() !== '.dwg') {
    throw new Error('CAD 还原结果不属于本机输出目录。')
  }
  const dwg = await stat(dwgPath)
  if (!dwg.isFile() || dwg.size < 1024 || !/^AC10\d{2}$/u.test(await header(dwgPath, 6))) {
    throw new Error('CAD 还原结果文件校验失败。')
  }
  return dwgPath
}

/** Validate the preview against an already verified, canonical drawing path. */
export async function validateLocalPdf(dwgPath: string, path: string): Promise<string> {
  if (!isAbsolute(path) || extname(path).toLowerCase() !== '.pdf') {
    throw new Error('CAD 还原结果路径或格式无效。')
  }
  const pdfPath = await realpath(path)
  if (dirname(pdfPath) !== dirname(dwgPath) || extname(pdfPath).toLowerCase() !== '.pdf') {
    throw new Error('CAD 还原结果不属于本机输出目录。')
  }
  const pdf = await stat(pdfPath)
  if (!pdf.isFile() || pdf.size < 1024 || !(await header(pdfPath, 5)).startsWith('%PDF-')) {
    throw new Error('CAD 还原结果文件校验失败。')
  }
  return pdfPath
}

/** Vector restorations require both generated files in the same output directory. */
export async function validateCadRestoreResult(root: DrawingRoot, input: unknown) {
  const candidate = resultInput.parse(input)
  const dwgPath = await validateLocalDwg(root, candidate.dwgPath)
  const pdfPath = await validateLocalPdf(dwgPath, candidate.pdfPath)
  return { dwgPath, pdfPath, summary: candidate.summary }
}
