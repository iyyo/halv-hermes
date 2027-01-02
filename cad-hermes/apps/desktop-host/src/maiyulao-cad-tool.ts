import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { requestLocalCad } from './cad-local-request.ts'

export const maiyulaoCadToolName = 'halv_maiyulao_cad'
const manifestSchema = z.object({
  skillId: z.literal('maiyulao-cad'), schemaVersion: z.literal(1),
  runtime: z.object({ kind: z.literal('host-tool'), tools: z.array(z.string()) }),
})

const pageSize = 6000
const pageRequest = z.object({
  id: z.uuid(), offset: z.number().int().nonnegative().default(0), find: z.string().min(1).max(128).optional(),
})
interface CadReport { id: string; text: string }

function page(report: CadReport, offset: number, find?: string) {
  const index = find ? report.text.indexOf(find, offset) : offset
  if (index < 0 || index >= report.text.length) return { id: report.id, end: true, matched: false }
  const start = find ? Math.max(offset, index - 300) : offset
  const end = Math.min(start + pageSize, report.text.length)
  return { id: report.id, offset: start, length: report.text.length,
    next: end < report.text.length ? end : null, fragment: report.text.slice(start, end) }
}

export function registerMaiyulaoCadTool(ctx: Context): void {
  const reports = new WeakMap<object, CadReport>()
  ctx.tools.register(defineTool({
    name: maiyulaoCadToolName,
    description: 'Maiyulao CAD 本机绘图、局部改图、图纸集识读、查询、量算、审图、比对、批注、PDF 转 DWG/DXF 及批量导出。cad_eval 使用隔离 CAD 内核，输出另存。可用 dts 查看完整 API。',
    environment: 'bound',
    parameters: {
      operation: { type: 'string', required: true,
        enum: ['inspect', 'stats', 'query', 'measure', 'render', 'import-pdf', 'audit', 'diff', 'annotate', 'cad_eval', 'dts', 'doctor', 'result_page'],
        description: 'inspect/stats 概况或统计，query 查询，measure 算量，render 导出，import-pdf 单页转可编辑图纸（optionsJson 如 {"page":1,"format":"dwg","mode":"recover"}），audit 审图，diff 版本比对，annotate 批注。绘图、改图和批处理用 cad_eval。大结果用 result_page 读取。' },
      optionsJson: { type: 'string', description: '直接操作的 JSON 对象，使用上游长选项名（省略 --）。audit 用 {"domain":"mcad","spec":true} 检查机械图和文件规范，按 spec_audit 的错误与警告数判断。measure 用 {"xlsx":true} 导出单布局 Excel 量算表，或 {"csv-dir":true}。render 可用 {"format":"pdf","split-frames":true}。输出路径由桌面端分配。' },
      files: { type: 'string', enum: ['none', 'single', 'pair', 'multiple'],
        description: 'cad_eval 选图模式。默认 single，比对用 pair 依次选择旧版和新版，批量用 multiple，新建图纸用 none。' },
      code: { type: 'string', description: 'cad_eval 的 JS/TS 函数体。inputs 为已选文件的相对路径数组。只用相对路径另存，显式 return 摘要，如 return cad.audit(inputs[0]);' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, result) => [{ type: 'text', text: result }],
    },
    async execute(input, exec) {
      const root = process.env.HALV_DESKTOP_MANAGED_SKILLS
      const manifest = root && await readFile(join(root, 'maiyulao-cad', 'skill.json'), 'utf8')
        .then(value => manifestSchema.parse(JSON.parse(value))).catch(() => null)
      if (!manifest || !manifest.runtime.tools.includes(maiyulaoCadToolName)) {
        throw new ToolContextUnavailableError('请在技能页启用工程制图与识读，并检查 Maiyulao CAD 是否已安装。')
      }
      const agent = exec.agent
      if (input.operation === 'result_page') {
        const report = agent && reports.get(agent)
        const options = pageRequest.parse(JSON.parse(input.optionsJson ?? '{}'))
        if (!report || options.id !== report.id) throw new ToolArgsError(['结果已过期或不属于当前会话。'])
        return JSON.stringify(page(report, options.offset, options.find))
      }
      const raw = await requestLocalCad(JSON.stringify(input), exec.signal, agent?.session.id ?? '', 'maiyulao')
      if (!agent || raw.length <= pageSize) return raw
      const data = z.object({
        files: z.array(z.string()),
        spec_audit: z.object({
          error_count: z.number().int().nonnegative(),
          warning_count: z.number().int().nonnegative(),
          truncated: z.boolean(),
        }).optional(),
      }).parse(JSON.parse(raw))
      const report = { id: randomUUID(), text: raw }
      reports.set(agent, report)
      return JSON.stringify({ ok: true, fileCount: data.files.length, files: data.files.slice(0, 12), spec_audit: data.spec_audit,
        hint: '仅首段。需要更多内容时调用 result_page，optionsJson 填 id 和 offset=next 或 find 关键词。只保留当前会话最近一份大结果。',
        page: page(report, 0) })
    },
  }))
}
