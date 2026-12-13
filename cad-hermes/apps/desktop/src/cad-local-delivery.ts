/** Produce and validate the two files before reporting a completed drawing. */
import { execFile } from 'node:child_process'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

async function checkHeader(path: string, size: number, pattern: RegExp): Promise<void> {
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(size)
    const { bytesRead } = await file.read(header, 0, size, 0)
    const metadata = await file.stat()
    if (!metadata.isFile() || metadata.size <= size || bytesRead !== size || !pattern.test(header.toString('latin1'))) {
      throw new Error('CAD 导出文件格式无效')
    }
  } finally {
    await file.close()
  }
}

/** @returns Paired output paths and whether a live AutoCAD document was drawn. */
export async function deliverLocalDrawing(options: {
  root: string
  script: string
  input: string
  name: string
  draw: (dwgPath: string, pdfPath: string) => Promise<boolean | 'rejected'>
  progress: (message: string) => void
}) {
  let folder = await mkdtemp(join(options.root, 'HALV-CAD-'))
  let dwgPath = join(folder, `${options.name}.dwg`)
  let pdfPath = join(folder, `${options.name}.pdf`)
  const execute = async (stage: string, args: string[] = []) => {
    const python = process.env.HALV_CAD_PYTHON ?? process.env.OMNICAD_PYTHON
      ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'OmniCAD', '.venv', 'Scripts', 'python.exe') : undefined)
    if (!python || !isAbsolute(python)) throw new Error('请配置 HALV_CAD_PYTHON 为 CAD 出图环境的 Python 绝对路径')
    try {
      await run(python, [options.script, folder, stage, '--name', options.name, ...args], { timeout: 90_000, windowsHide: true })
    } catch (error) {
      const detail = error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim().slice(-1200) : ''
      throw new Error(`CAD ${stage === 'render' ? 'PDF 导出' : 'DWG 转换'}失败${detail ? `，${detail}` : ''}`, { cause: error })
    }
  }
  let cadAttempted = false
  try {
    options.progress('正在检测本机 AutoCAD')
    cadAttempted = true
    const result = await options.draw(dwgPath, pdfPath)
    const live = result === true
    if (!live) {
      if (result === 'rejected') {
        options.progress('AutoCAD 重试 3 次后仍拒绝调用，正在使用独立转换器出图')
        folder = await mkdtemp(join(options.root, 'HALV-CAD-'))
        dwgPath = join(folder, `${options.name}.dwg`)
        pdfPath = join(folder, `${options.name}.pdf`)
      }
      cadAttempted = false
      const converter = process.env.HALV_CAD_DXF2DWG
      const reader = process.env.HALV_CAD_DWGREAD
      if (!converter || !reader || !isAbsolute(converter) || !isAbsolute(reader)) {
        throw new Error('独立出图需要配置 HALV_CAD_DXF2DWG 和 HALV_CAD_DWGREAD 的绝对路径')
      }
      await writeFile(join(folder, 'input.json'), options.input, { flag: 'wx' })
      options.progress('正在校验图纸并导出 PDF')
      await execute('render')
      options.progress('正在转换并回读校验 DWG')
      await execute('convert', ['--converter', converter, '--reader', reader])
    }
    await checkHeader(dwgPath, 6, /^AC10\d{2}$/)
    await checkHeader(pdfPath, 5, /^%PDF-$/)
    return { dwgPath, pdfPath, live }
  } catch (error) {
    // AutoCAD may still hold the document or write to its destination after a timeout.
    if (!cadAttempted) await rm(folder, { recursive: true, force: true }).catch(cleanupError => {
      console.warn('CAD export cleanup failed', cleanupError)
    })
    throw error
  }
}
