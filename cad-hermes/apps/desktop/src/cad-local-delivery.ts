/** Publish verified drawings and previews while keeping conversion files private. */
import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const deliveryStages = { build: '图元构建', convert: 'DWG 转换与回读', render: 'PDF 导出' }

/** A failed delivery states whether a live CAD document may still exist. */
export class LocalDrawingDeliveryError extends Error {
  constructor(message: string, readonly mayHaveWritten: boolean, options?: ErrorOptions) {
    super(message, options)
  }
}

async function checkHeader(path: string, size: number, pattern: RegExp): Promise<void> {
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(size)
    const { bytesRead } = await file.read(header, 0, size, 0)
    const metadata = await file.stat()
    if (!metadata.isFile() || metadata.size < 1024 || bytesRead !== size || !pattern.test(header.toString('latin1'))) {
      throw new Error('CAD 导出文件格式无效')
    }
  } finally {
    await file.close()
  }
}

export interface DrawingArchive {
  save(dwgPath: string, previewPath: string): Promise<void>
  failed(error: unknown): void
}

export interface LocalDrawingFiles {
  dwgPath: string
  pdfPath?: string
}

/** A preview failure must preserve the verified source drawing. */
export async function deliverLocalDrawing(options: {
  root: string
  script: string
  input: string
  name: string
  progress: (message: string) => void
  archive?: DrawingArchive | undefined
}): Promise<LocalDrawingFiles> {
  const folder = await mkdtemp(join(tmpdir(), 'halv-drawing-'))
  const drawing = join(folder, `${options.name}.dwg`)
  const preview = join(folder, `${options.name}.pdf`)
  const cleanup = () => rm(folder, { recursive: true, force: true }).catch(error => {
    console.warn('CAD export cleanup failed', error)
  })
  const execute = async (stage: keyof typeof deliveryStages, args: string[] = []) => {
    const python = process.env.HALV_CAD_PYTHON ?? process.env.OMNICAD_PYTHON
      ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'OmniCAD', '.venv', 'Scripts', 'python.exe') : undefined)
    if (!python || !isAbsolute(python)) throw new Error('请配置 HALV_CAD_PYTHON 为 CAD 出图环境的 Python 绝对路径')
    try {
      await run(python, [options.script, folder, stage, '--name', options.name, ...args], { timeout: 90_000, windowsHide: true })
    } catch (error) {
      const detail = error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr.trim().slice(-1200) : ''
      throw new Error(`CAD ${deliveryStages[stage]}失败${detail ? `，${detail}` : ''}`, { cause: error })
    }
  }
  const archive = async (target: DrawingArchive) => {
    try {
      await target.save(drawing, preview)
    } catch (error) {
      target.failed(error)
    } finally {
      await cleanup()
    }
  }
  let output: string | undefined
  try {
    const converter = process.env.HALV_CAD_DXF2DWG
    const reader = process.env.HALV_CAD_DWGREAD
    if (!converter || !reader || !isAbsolute(converter) || !isAbsolute(reader)) {
      throw new Error('独立出图需要配置 HALV_CAD_DXF2DWG 和 HALV_CAD_DWGREAD 的绝对路径')
    }
    await writeFile(join(folder, 'input.json'), options.input, { flag: 'wx' })
    options.progress('正在构建图元并校验尺寸')
    await execute('build')
    options.progress('正在转换并回读校验 DWG')
    await execute('convert', ['--converter', converter, '--reader', reader])
    await checkHeader(drawing, 6, /^AC10\d{2}$/)
    output = await mkdtemp(join(options.root, 'HALV-CAD-'))
    const dwgPath = join(output, `${options.name}.dwg`)
    const partial = join(output, 'drawing.partial')
    await copyFile(drawing, partial)
    await rename(partial, dwgPath)
    const pdfPath = join(output, `${options.name}.pdf`)
    try {
      options.progress('正在从回读图纸导出 PDF')
      await execute('render')
      await checkHeader(preview, 5, /^%PDF-$/)
      await copyFile(preview, partial)
      await rename(partial, pdfPath)
    } catch (error) {
      console.error('cad_local_pdf_export_failed', error instanceof Error ? error.message : 'unknown')
      await rm(partial, { force: true }).catch(() => undefined)
      await cleanup()
      return { dwgPath }
    }
    if (options.archive) void archive(options.archive)
    else await cleanup()
    return { dwgPath, pdfPath }
  } catch (error) {
    await cleanup()
    if (output) await rm(output, { recursive: true, force: true }).catch(cleanupError => {
      console.warn('CAD partial output cleanup failed', cleanupError)
    })
    throw new LocalDrawingDeliveryError(error instanceof Error ? error.message : String(error), false, { cause: error })
  }
}
