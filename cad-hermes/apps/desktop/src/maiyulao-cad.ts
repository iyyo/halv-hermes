import { constants } from 'node:fs'
import { copyFile, lstat, mkdtemp, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { runKernel } from './maiyulao-kernel.ts'
import { drawingPath, type DrawingRoot } from './cad-output-folder.ts'
import { measurementWorkbook, requestSchema, type CadRequest } from './maiyulao-commands.ts'

const drawings = ['dwg', 'dxf']
const supported = [...drawings, 'dst', 'dwt', 'dws', 'pdf', 'toml', 'shx', 'png', 'jpg', 'jpeg']
const outputs = new Set([...drawings, 'svg', 'pdf', 'geojson', 'csv', 'xlsx', 'json', 'png', 'jpg', 'jpeg', 'webp', 'txt', 'toml', 'glb'])
export type CadPicker = (title: string, multiple: boolean, extensions: string[]) => Promise<string[]>

async function selectFiles(request: CadRequest, pick?: CadPicker) {
  if (request.operation === 'dts' || request.operation === 'doctor' || (request.operation === 'cad_eval' && request.files === 'none')) return []
  if (!pick) throw new Error('桌面文件选择器不可用。')
  if (request.operation === 'import-pdf') {
    const [pdf] = await pick('选择待转换的 PDF 图纸', false, ['pdf'])
    return pdf ? [pdf] : undefined
  }
  const extensions = request.operation === 'cad_eval' || request.operation === 'inspect' ? supported : drawings
  if (request.operation === 'audit' && request.optionsJson.standards === true) {
    const [drawing] = await pick('选择待审图纸', false, drawings)
    if (!drawing) return
    const [standard] = await pick('选择审图标准', false, ['dws', 'dwt', 'toml'])
    return standard ? [drawing, standard] : undefined
  }
  if (request.operation === 'diff' || (request.operation === 'cad_eval' && request.files === 'pair')) {
    const [before] = await pick('选择旧版图纸', false, drawings)
    if (!before) return
    const [after] = await pick('选择新版图纸', false, drawings)
    return after ? [before, after] : undefined
  }
  const multiple = request.operation === 'cad_eval' && request.files === 'multiple'
  const paths = await pick(multiple ? '选择图纸和相关参考文件' : '选择要处理的图纸', multiple, extensions)
  return paths.length ? paths : undefined
}

async function stageFiles(workspace: string, paths: string[]) {
  const inputs: string[] = []
  const names = new Set<string>()
  for (const path of paths) {
    if (!supported.includes(extname(path).slice(1).toLowerCase()) || !(await lstat(path)).isFile()) {
      throw new Error('请选择支持的本机图纸或参考文件。')
    }
    let name = basename(path).replace(/^-/u, '_')
    if (/^(output|redline|preview|labels)\./iu.test(name)) name = 'input-' + name
    while (names.has(name.toLowerCase())) name = 'copy-' + name
    names.add(name.toLowerCase())
    await copyFile(path, join(workspace, name), constants.COPYFILE_EXCL)
    inputs.push(name)
  }
  return inputs
}

async function publish(workspace: string, root: DrawingRoot, inputs: string[], signal: AbortSignal, request: CadRequest) {
  const entries = await readdir(workspace, { recursive: true })
  const files = []
  for (const name of entries) {
    if (inputs.includes(name) || !outputs.has(extname(name).slice(1).toLowerCase())) continue
    const info = await lstat(join(workspace, name))
    if (info.isFile() && info.size > 0) files.push(name)
  }
  if (request.operation === 'measure' && request.optionsJson.xlsx && !files.includes(measurementWorkbook)) {
    throw new Error('CAD 内核未生成请求的 Excel 量算表。')
  }
  if (request.operation === 'import-pdf' && !files.includes('output.' + request.optionsJson.format)) {
    throw new Error('CAD 内核未生成请求的可编辑图纸。')
  }
  if (!files.length) return []
  const directory = await mkdtemp(join(await drawingPath(root), 'HALV-CAD-'))
  try {
    for (const name of files) {
      signal.throwIfAborted()
      const target = join(directory, name)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(join(workspace, name), target, constants.COPYFILE_EXCL)
    }
    signal.throwIfAborted()
    return files.map(name => join(directory, name))
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

export async function runMaiyulao(input: unknown, root: DrawingRoot, pick?: CadPicker,
  stopped = () => false, cancel?: AbortSignal): Promise<string> {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 512 * 1024) throw new Error('CAD 请求格式或长度无效。')
  const request = requestSchema.parse(JSON.parse(input))
  const timeout = AbortSignal.timeout(220_000)
  const deadline = cancel ? AbortSignal.any([timeout, cancel]) : timeout
  const paths = await selectFiles(request, pick)
  if (!paths) return '已取消选择图纸。'
  if (stopped() || deadline.aborted) throw new Error('CAD 请求已结束。')
  const workspace = await mkdtemp(join(tmpdir(), 'halv-maiyulao-'))
  try {
    const inputs = await stageFiles(workspace, paths)
    const reply = await runKernel(workspace, request, inputs, deadline)
    deadline.throwIfAborted()
    if (stopped()) throw new Error('CAD 请求已结束。')
    const files = await publish(workspace, root, inputs, deadline, request)
    if (!files.length && ['render', 'annotate'].includes(request.operation)) throw new Error('CAD 内核未生成可交付文件。')
    return JSON.stringify({ ...reply, inputs, files }, (_key, value: unknown) => {
      if (typeof value !== 'string') return value
      const local = value.replace(/^\\\\\?\\/u, '')
      return local.startsWith(workspace) ? local.slice(workspace.length + 1) : value
    })
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 3 })
  }
}
