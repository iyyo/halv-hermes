/** Registers the CAD drafting operation for the selected workspace. */
import { randomUUID } from 'node:crypto'
import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { requestLocalCad } from './cad-local-request.ts'
import { ballValveSchematic } from './cad-ball-valve.ts'
import { registerLocalDrawingResult } from './cad-local-files.ts'
import { defineTool, EnvironmentUnavailableError, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { EnvironmentFiles } from '@deepseek-ai/dsh-fs-env'
import { remoteSandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import type { EnvironmentContext, EnvironmentRegistry } from '@deepseek-ai/dsh-environment'
import type {} from '@deepseek-ai/dsh-api-workspace-files'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'

// Managed reviews use a job-bound host call, outside the independent workspace DXF tool.
export { flangeReviewToolId, reviewManagedFlange } from './cad-managed-tool.ts'
export const cadDraftToolName = 'halv_cad_draft'
const skillManifest = z.object({
  skillId: z.string(), schemaVersion: z.literal(1),
  runtime: z.object({ kind: z.literal('host-tool'), tools: z.array(z.string()) }),
})

export async function drawingSkillEnabled(tool = cadDraftToolName): Promise<boolean> {
  const disabled = process.env.HALV_DESKTOP_DRAFT_DISABLED_FILE
  if (!disabled) return true
  const ids = process.env.HALV_DESKTOP_MANAGED_SKILL_IDS
  const missing = (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
  if ((!ids || await access(join(ids, 'omnicad-drafting')).then(() => false, missing))
    && await access(disabled).then(() => false, missing)) return true
  const root = process.env.HALV_DESKTOP_MANAGED_SKILLS
  if (!root) return false
  const directories = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const directory of directories) {
    if (!directory.isDirectory()) continue
    try {
      const manifest = skillManifest.parse(JSON.parse(await readFile(join(root, directory.name, 'skill.json'), 'utf8')))
      if (manifest.skillId !== directory.name) continue
      if (manifest.runtime.tools.includes(tool)) return true
      // The original drawing release predates the separate review-draft tool.
      if (tool === 'halv_prepare_cad_restore' && directory.name === 'omnicad-drafting'
        && manifest.runtime.tools.includes(cadDraftToolName)) return true
    } catch {
      // Installation may have been withdrawn while the tool was starting.
    }
  }
  return false
}

async function draftInWorkspace(request: { cwd: string; filename: string; kind: string; input: string },
  env: EnvironmentContext): Promise<string> {
  const result = await env.exec(['/bin/sh', '-c',
    'umask 077; set -C; exec 3> "$2" || exit 1; python3 /opt/halv/run_draft.py "$1" >&3 || { rm -f -- "$2"; exit 1; }',
    'halv-cad-draft', request.kind, request.filename], { cwd: request.cwd, input: request.input })
  return result.exitCode === 0 ? '' : result.stderr || 'CAD drafting failed in the isolated workspace.'
}

/** @param ctx - Booted Desktop Host. @param token - Credential for the optional legacy drafting service. */
export function registerCadDraftTool(ctx: Context, token?: string): void {
  let remote: { registry: EnvironmentRegistry; files: EnvironmentFiles } | undefined
  ctx.inject(['environments'], (scope) => {
    const registry = scope.environments
    scope.effect(() => {
      remote = { registry, files: new EnvironmentFiles(registry) }
      return () => { remote = undefined }
    }, 'CAD drafting environment files')
  })
  ctx.tools.register(defineTool({
    name: cadDraftToolName,
    description: '按用户明确尺寸新绘图，交付 DWG 源文件和 PDF。矢量单页 PDF 还原使用 halv_restore_cad_pdf。扫描 PDF 先用 halv_read_cad_pdf 识读，图片使用会话图像，再用 halv_prepare_cad_restore 保存识别稿，让用户通过会话中的确认区生成。用户只询问 PDF 内容或尺寸时使用 halv_read_cad_pdf。本工具 kind=manifest 接收完整图元清单，标注轴投影长度须与 expected 确认尺寸一致。关键尺寸没有可信基准时，结果须标明模型尺寸未校准。按工具返回的实际文件提供全部可点击链接，不调用 AutoCAD 打开图纸。桌面宿主负责本机绘制，工具可从隔离会话调用。用户同意法兰样例时传 kind=sample。只有明确要求 DXF ZIP 时使用 destination=archive。',
    environment: 'bound',
    parameters: {
      kind: { type: 'string', required: true, enum: ['sample', 'ball-valve', 'manifest', 'recipe', 'inspect', 'rebuild'], description: 'ball-valve 仅用于未指定尺寸、型号及特殊要求的手动法兰球阀二维示意，省略 input。sample 为内置法兰样例，manifest 为图元清单，recipe 仅用于 DXF ZIP。inspect 本机只读分析 DWG，rebuild 整图另存 DWG 并重开对照，保留原坐标和纸空间布局。两者均通过本机文件选择器选图，无需 input。' },
      input: { type: 'string', description: [
        'manifest 的 JSON 字符串，根对象为 {"version":1,"units":"mm","sheet":{"bounds":[左,下,右,上]},"entities":[图元]}。sample 无需填写。',
        '带图框的图纸必须提供 sheet.bounds，按图框左下角和右上角坐标填写。所有图元都必须落在图框内。无图框时省略 sheet。',
        '坐标均为二维数值数组 [x,y]，单位毫米，角度单位为度。entities 包含 1 至 2000 个图元。',
        '各图元完整格式如下，按实际图纸填写数值。',
        '{"type":"line","start":[0,0],"end":[100,0]}',
        '{"type":"circle","center":[0,0],"radius":50}',
        '{"type":"arc","center":[0,0],"radius":50,"start_angle":0,"end_angle":180}',
        '{"type":"polyline","points":[[0,0],[100,0],[100,50]],"closed":true}',
        '{"type":"spline","points":[[0,0],[50,100],[100,0]]}，至少三个点。',
        '{"type":"text","insert":[0,60],"text":"法兰","height":5}',
        '{"type":"linear_dimension","start":[0,0],"end":[100,0],"base":[50,-20],"angle":0,"expected":100}，expected 只填写已确认尺寸。angle 默认 0，竖向标注填 90。',
        'radius 和 height 必须大于零。坐标绝对值、半径和字高至多 1000000。',
        '每个图元可选 layer 字段，使用中文、字母、数字、下划线、空格或横杠，最多 64 字符。',
        '直接按上述格式构造完整图纸即可，无需通过无效调用探测字段或在隔离环境搜索本机文件。',
        'recipe 用于 archive，按技能中的 recipe 规范提供 JSON。',
      ].join('\n') },
      destination: { type: 'string', enum: ['cad', 'archive'], description: '默认 cad，由桌面宿主生成 DWG 和 PDF。archive 在隔离工作区生成 DXF ZIP。' },
    },
    output: {
      schema: { type: 'string' },
      render: (args, result) => [{ type: 'text', text: args.destination === 'archive' ? `已生成 DXF 压缩包 ${result}` : result }],
    },
    async execute({ kind, input, destination }, exec) {
      if (!await drawingSkillEnabled()) throw new ToolContextUnavailableError('请在技能页启用工程制图与识读。')
      if (kind === 'ball-valve') {
        if (destination === 'archive' || input?.trim()) throw new ToolArgsError(['球阀示意只需 kind，有指定尺寸请用 manifest。'])
        const result = await requestLocalCad(ballValveSchematic(), exec.signal, exec.agent?.session.id ?? '')
        return registerLocalDrawingResult(ctx, '手动法兰球阀开启状态，纵剖及端视示意，模型尺寸未校准。\n' + result)
      }
      if (kind === 'inspect' || kind === 'rebuild') {
        if (destination === 'archive' || input !== undefined) throw new ToolArgsError(['选取本机 DWG 时只需提供 kind。'])
        return registerLocalDrawingResult(ctx, await requestLocalCad('', exec.signal, exec.agent?.session.id ?? '', kind))
      }
      if (kind === 'sample') {
        if (destination === 'archive') throw new ToolArgsError(['内置样例请使用 destination=cad。'])
        const root = process.env.HALV_DESKTOP_SKILL_DIR
        if (!root) throw new ToolContextUnavailableError('桌面安装缺少内置法兰样例。')
        const sample = await readFile(join(root, 'omnicad-drafting', 'examples', 'flange-cad-acceptance.json'), {
          encoding: 'utf8', signal: exec.signal,
        })
        return registerLocalDrawingResult(ctx, await requestLocalCad(sample, exec.signal, exec.agent?.session.id ?? ''))
      }
      if (!input?.trim()) throw new ToolArgsError(['请提供 input 图纸 JSON。'])
      if (destination !== 'archive') {
        if (kind !== 'manifest') throw new ToolArgsError(['本机 CAD 绘图请使用 kind=manifest，将尺寸转为图元清单后调用。'])
        return registerLocalDrawingResult(ctx, await requestLocalCad(input, exec.signal, exec.agent?.session.id ?? ''))
      }
      const session = exec.agent?.session
      if (!session) throw new ToolContextUnavailableError('CAD drafting requires a session workspace.')
      const { signal, environment } = exec
      const policy = exec.agent.ctx.get('sandboxPolicy')?.resolve({ session })
      if (!policy || policy.mode === 'read-only') throw new ToolContextUnavailableError('CAD drafting requires a writable session workspace.')
      if (Buffer.byteLength(input) > 2 * 1024 * 1024) throw new ToolArgsError(['CAD input exceeds 2 MiB.'])
      const filename = `halv-cad-${randomUUID()}.zip`
      let save: (bytes: Uint8Array) => Promise<unknown>
      if (environment === undefined) {
        const scope = await ctx.workspaceFiles.scopeOf(session.id, signal)
        if (!scope) throw new ToolContextUnavailableError('CAD drafting requires a writable session workspace.')
        const target = await ctx.fs.resolve(filename, { cwd: scope.workspaceRoot, signal })
        save = bytes => ctx.fs.writeBytes(target, bytes, { kind: 'createIfAbsent' }, signal, policy)
      } else {
        if (remote === undefined) throw new EnvironmentUnavailableError(environment.id)
        const { registry, files } = remote
        const handle = registry.handle(environment.id)
        const cwd = environment.cwd ?? (await registry.capabilities(handle, { signal })).cwd
        const environmentPolicy = await remoteSandboxPolicy(policy, cwd, () => Promise.resolve(cwd))
        const fs = files.files(handle)
        const target = await fs.resolve(filename, { cwd, signal })
        const draft = registry.define(draftInWorkspace, { result: z.string() })
        const failure = await draft(handle, { cwd, filename, kind, input }, {
          signal, ...(environmentPolicy === undefined ? {} : { sandbox: environmentPolicy }),
        })
        if (failure) throw new ToolContextUnavailableError(failure)
        return target.displayPath
      }
      if (!token) throw new ToolContextUnavailableError('CAD drafting requires the isolated workspace.')
      const response = await fetch(`http://127.0.0.1:19611/${kind}`, {
        method: 'POST', redirect: 'error', body: input,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(105_000)]),
      })
      if (!response.ok || response.headers.get('content-type') !== 'application/zip') {
        await response.body?.cancel()
        throw new ToolContextUnavailableError(`CAD drafting service returned HTTP ${response.status}.`)
      }
      const chunks: Uint8Array[] = []
      let length = 0
      if (!response.body) throw new ToolContextUnavailableError('CAD drafting service returned an empty response.')
      for await (const chunk of response.body) {
        length += chunk.byteLength
        if (length > 16 * 1024 * 1024) throw new ToolContextUnavailableError('CAD archive exceeds 16 MiB.')
        chunks.push(chunk)
      }
      if (length === 0) throw new ToolContextUnavailableError('CAD drafting service returned an empty archive.')
      await save(Buffer.concat(chunks, length))
      return filename
    },
  }))
}
