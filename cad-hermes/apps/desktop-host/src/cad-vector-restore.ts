/** Recover an editable sheet from a conversation PDF on the desktop host. */
import { execFile } from 'node:child_process'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { registerLocalDrawingResult } from './cad-local-files.ts'
import { requestLocalCad } from './cad-local-request.ts'

export const cadVectorRestoreToolName = 'halv_restore_cad_pdf'
const run = promisify(execFile)
const mib = 1024 * 1024

function oversizedPdfHint(ctx: Context, bytes: number) {
  // halv_read_cad_pdf 按整份附件检查 Office Kit 的输入上限，页图大小另行校验。
  const office = [...(ctx.get('loader')?.entries() ?? [])].find(entry => entry.options.id === 'office-kit')
  const config = z.object({ maxInputBytes: z.int().positive() }).safeParse(office?.fiber?.effectiveConfig)
  const choices: string[] = []
  if (bytes <= 32 * mib) choices.push('在会话中点「生成气泡图」进行原图标泡')
  if (!office?.disabled && config.success && bytes <= config.data.maxInputBytes) choices.push('使用 halv_read_cad_pdf 逐页识读')
  const alternatives = choices.length ? '可' + choices.join('，或') + '。' : ''
  return '此 PDF 超过整页矢量还原的 1 MiB 上限。' + alternatives
    + '如需还原，请按页拆分或压缩为 1 MiB 以内的单页矢量 PDF 后重新上传。'
}

const readbackReport = z.object({
  modelEntities: z.number().int().positive(),
  dimensionsMm: z.array(z.number().positive()),
})

/** Describe only measurements verified on the converted DWG. */
export function vectorSummary(report: unknown, calibrated: boolean): string {
  const { modelEntities, dimensionsMm } = readbackReport.parse(report)
  const result = `已生成整页可编辑 DWG，模型空间回读 ${modelEntities} 个图元。`
  if (!calibrated) return result + '按 PDF 纸面比例还原，实物尺寸未校准。'
  if (!dimensionsMm.length) throw new Error('缺少尺寸回读数据。')
  const sizes = [...new Set(dimensionsMm)].sort((a, b) => b - a).join('、')
  return result + `已核对 ${dimensionsMm.length} 处间距（${sizes} mm）。`
    + '原标注为独立线条和文字，整图 1:1 精度及装配关系尚未验证。'
}

/** Select the current turn's only PDF, or a uniquely named historical upload when specified. */
export async function selectDrawingPdf(session: Agent['session'], name?: string, digest?: string): Promise<FileAttachmentRef> {
  if ((name && !/\.pdf$/iu.test(name)) || (digest && !/^[a-f0-9]{8}$/iu.test(digest))) {
    throw new ToolArgsError(['请使用会话中 PDF 的原始文件名和附件标识中的八位摘要。'])
  }
  const all = new Map<string, FileAttachmentRef>()
  const current = new Map<string, FileAttachmentRef>()
  for (const event of await session.readEvents()) {
    if (event.type === 'turn/start') current.clear()
    if (event.type !== 'user/message' && event.type !== 'agent/inbox/spliced') continue
    const messages = event.type === 'user/message' ? [event.data] : event.data.inserted
    for (const message of messages) {
      for (const block of message.content) {
        if (block.type !== 'file' || !/\.pdf$/iu.test(block.attachment.name)) continue
        const file = block.attachment
        if (name && name !== file.name) continue
        if (digest && !file.attachmentId.startsWith('sha256:' + digest.toLowerCase())) continue
        current.set(file.attachmentId, file)
        all.set(file.attachmentId, file)
      }
    }
  }
  const candidates = name || digest ? all : current
  if (candidates.size > 1) throw new ToolArgsError(['有多份 PDF，请根据用户指明的文件名选择。目标不明确时只问要处理哪一份。'])
  const file = candidates.values().next().value
  if (!file) throw new ToolArgsError([name || digest
    ? '当前会话找不到匹配的 PDF，请核对附件。'
    : '本轮没有 PDF 附件。需要处理历史图纸时，请先指明文件名。'])
  return file
}

/** Restore the selected sheet, then report only the checks completed on its DWG readback. */
export function registerCadVectorRestore(ctx: Context): void {
  ctx.inject(['attachments', 'tools', 'workspaceFiles'], (scope) => {
    scope.effect(() => scope.tools.register(defineTool({
      name: cadVectorRestoreToolName,
      description: '用户要求把 PDF 图纸还原、照图转成 CAD/DWG 或交付可编辑图纸时首选此工具。当前轮只有一份 PDF 时省略参数即可，无需用户选技能。当前轮没有附件时不得猜历史文件。多份 PDF 时按用户指定的文件名选择。同名文件使用附件摘要区分。工具不支持的 PDF 再调用 halv_read_cad_pdf 识读。按实际回读范围说明校验结果，纸面比例不能冒充模型工程尺寸。',
      environment: 'bound',
      parameters: {
        name: { type: 'string', description: '多份 PDF 时填写用户指定的原文件名。' },
        digest: { type: 'string', description: '同名 PDF 时填写附件 sha256 后的八位摘要。' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute({ name, digest }, { agent, signal }) {
        if (!agent) throw new ToolContextUnavailableError('请在图纸所在会话中操作。')
        const reference = await selectDrawingPdf(agent.session, name, digest)
        signal.throwIfAborted()
        if (reference.bytes > mib) throw new ToolArgsError([oversizedPdfHint(scope, reference.bytes)])
        const root = await requestLocalCad('', signal, agent.session.id, 'output-root')
          .catch((error: unknown) => {
            throw new ToolContextUnavailableError(error instanceof Error ? error.message : '读取图纸保存位置失败。', { cause: error })
          })
        const skills = process.env.HALV_DESKTOP_SKILL_DIR
        const converter = process.env.HALV_CAD_DXF2DWG
        const python = process.env.HALV_CAD_PYTHON ?? process.env.OMNICAD_PYTHON ??
          join(process.env.LOCALAPPDATA ?? '', 'OmniCAD', '.venv', 'Scripts', 'python.exe')
        if (!root || !skills || !converter || ![root, skills, converter, python].every(isAbsolute)) {
          throw new ToolContextUnavailableError('桌面端缺少矢量还原所需的本机 Python 或 DWG 转换工具。')
        }
        const folder = await mkdtemp(join(root, 'HALV-CAD-'))
        const source = join(folder, 'source.pdf.input')
        const stem = reference.name.slice(0, -4).replace(/[^\p{L}\p{N} _-]/gu, '_').slice(0, 64).trim()
        const dwg = join(folder, `CAD-${stem}.dwg`)
        const pdf = join(folder, `CAD-${stem}.pdf`)
        const dxf = join(folder, 'draft.dxf')
        const readback = join(folder, 'readback.dxf')
        const scripts = join(skills, 'omnicad-drafting', 'scripts')
        const options = { signal, timeout: 45_000, windowsHide: true, cwd: folder }
        let stage = '读取会话附件'
        let summary: string
        try {
          const chunks = []
          let received = 0
          for await (const chunk of scope.attachments.readFileStream(reference, signal)) {
            received += chunk.byteLength
            if (received > reference.bytes) throw new ToolArgsError(['PDF 附件长度不一致。'])
            chunks.push(chunk)
          }
          if (received !== reference.bytes) throw new ToolArgsError(['PDF 附件内容不完整。'])
          await writeFile(source, Buffer.concat(chunks), { flag: 'wx', signal })
          stage = '解析 PDF 矢量'
          const conversion = await run(python, [join(scripts, 'restore_vector_sheet.py'), source, dxf], options)
          const result = z.object({ mode: z.enum(['unsupported', 'sheet', 'calibrated']) }).parse(JSON.parse(conversion.stdout))
          if (result.mode === 'unsupported') {
            throw new ToolArgsError(['此 PDF 暂不支持整页矢量转换。请直接用 halv_read_cad_pdf 读取原附件，识别尺寸和可重绘范围；无法核实的比例请向用户确认。'])
          }
          stage = '生成 DWG'
          await run(python, [join(scripts, 'cad_native_conversion.py'), dxf, dwg,
            '--converter', converter, '--fit-sheet'], { ...options, timeout: 75_000 })
          stage = '回读 DWG 并校验版面'
          await run(join(dirname(converter), 'dwg2dxf.exe'), ['-o', readback, dwg], options)
          const verified = await run(python, [join(scripts, 'verify_vector_sheet.py'), readback, pdf, dxf],
            { ...options, timeout: 90_000 })
          summary = vectorSummary(JSON.parse(verified.stdout), result.mode === 'calibrated')
          if ((await stat(dwg)).size < 1024 || (await stat(pdf)).size < 1024) throw new Error('还原结果不完整。')
          await Promise.all([source, dxf, readback].map(path => rm(path)))
        } catch (error) {
          await rm(folder, { recursive: true, force: true })
          signal.throwIfAborted()
          if (error instanceof ToolArgsError) throw error
          throw new ToolContextUnavailableError(`${stage}失败。`, { cause: error })
        }
        const delivery = await requestLocalCad(JSON.stringify({ dwgPath: dwg, pdfPath: pdf, summary }),
          signal, agent.session.id, 'restore-result').catch(() => '图纸已生成，结果卡暂不可用')
        return registerLocalDrawingResult(scope, `${summary}\n${delivery}\nDWG: ${dwg}\nPDF: ${pdf}`)
      },
    })), 'HALV CAD vector restore')
  })
}
