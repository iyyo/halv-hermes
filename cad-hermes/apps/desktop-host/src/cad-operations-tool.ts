import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-api-workspace-files'
import type { Session } from '@deepseek-ai/dsh-session'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { executeCadOperation, listCadOperations } from './cad-operations-runtime.ts'

export const cadOperationsToolName = 'halv_cad_operations'
const maxInputBytes = 32 * 1024 * 1024
const artifactResult = z.object({ artifacts: z.array(z.object({ path: z.string() })).optional() })
const runtimeManifest = z.object({ pythonPackages: z.object({ 'cad-operations-skill': z.literal('2.18.1') }) })
const skillManifest = z.object({
  schemaVersion: z.literal(1), skillId: z.literal('cad-operations'),
  runtime: z.object({ kind: z.literal('host-tool'), tools: z.array(z.string()) }),
})

export async function cadOperationsEnabled(): Promise<boolean> {
  const id = 'cad-operations'
  const managedIds = process.env.HALV_DESKTOP_MANAGED_SKILL_IDS
  if (managedIds && existsSync(join(managedIds, id))) {
    const active = process.env.HALV_DESKTOP_MANAGED_SKILLS
    if (!active) return false
    return readFile(join(active, id, 'skill.json'), 'utf8').then(value => {
      const parsed = skillManifest.safeParse(JSON.parse(value))
      return parsed.success && parsed.data.runtime.tools.includes(cadOperationsToolName)
    }).catch(() => false)
  }
  const disabled = process.env.HALV_DESKTOP_DISABLED_BUNDLED_SKILLS
  return !disabled || !existsSync(join(disabled, id))
}

function selectAttachment(session: Session, name: string, digest: string | undefined): FileAttachmentRef {
  if (digest !== undefined && !/^[a-f0-9]{8}$/u.test(digest)) throw new ToolArgsError(['附件摘要需要 sha256 后的八位字符。'])
  const matches = new Map<string, FileAttachmentRef>()
  for (const event of session.snapshotEvents()) {
    if (event.type !== 'user/message' && event.type !== 'agent/inbox/spliced') continue
    const messages = event.type === 'user/message' ? [event.data] : event.data.inserted
    for (const message of messages) {
      for (const block of message.content) {
        if (block.type !== 'file' || block.attachment.name !== name) continue
        if (digest && !block.attachment.attachmentId.startsWith(`sha256:${digest}`)) continue
        matches.set(block.attachment.attachmentId, block.attachment)
      }
    }
  }
  const match = matches.values().next().value
  if (!match || matches.size !== 1) throw new ToolArgsError(['从当前会话上传附件。同名时使用附件摘要区分。'])
  if (match.bytes > maxInputBytes) throw new ToolArgsError(['CAD Operations 单个附件上限 32 MiB。'])
  return match
}

async function generatedFiles(workspace: string, result: unknown): Promise<string[]> {
  const parsed = artifactResult.safeParse(result)
  if (!parsed.success || !parsed.data.artifacts) return []
  const files = []
  for (const artifact of parsed.data.artifacts.slice(0, 24)) {
    if (!isAbsolute(artifact.path) || !/\.(dxf|dwg|pdf|png|svg|json|csv|xlsx|docx|stl|step|glb)$/iu.test(artifact.path)) continue
    const path = await realpath(artifact.path).catch(() => undefined)
    if (!path) continue
    const parts = relative(workspace, path).split(sep)
    if (parts[0] !== 'tasks' || (parts.length < 4) || parts[2] !== 'output') continue
    if ((await stat(path).catch(() => undefined))?.isFile()) files.push(path)
  }
  return files
}

function parseArguments(json: string): Record<string, unknown> {
  try { return z.record(z.string(), z.unknown()).parse(JSON.parse(json)) } catch {
    throw new ToolArgsError(['argumentsJson 需要一个 JSON 对象。'])
  }
}

export function registerCadOperationsTool(ctx: Context, root: string, runtime: string): void {
  ctx.inject(['attachments', 'workspaceFiles', 'tools'], scope => {
    scope.effect(() => scope.tools.register(defineTool({
      name: cadOperationsToolName,
      description: '调用内置 CAD Operations 进行 2D/3D 出图、改图、验收和专业 CAD 计算。用 list 查工具、describe 查参数、execute 执行。用 import_attachment 导入会话里的 CAD、PDF 或规约文件。',
      environment: 'bound',
      parameters: {
        operation: { type: 'string', required: true, enum: ['list', 'describe', 'execute', 'import_attachment'] },
        target: { type: 'string', description: '目标 CAD 工具名，或 import_attachment 时的会话附件原文件名。' },
        digest: { type: 'string', description: '同名附件 sha256 后的八位摘要。' },
        argumentsJson: { type: 'string', description: '按 describe 返回的 JSON Schema 填写参数。路径使用本会话已导入的文件。' },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute({ operation, target, digest, argumentsJson }, { agent, signal }) {
        if (!agent) throw new ToolContextUnavailableError('请在 HALV CAD 会话里使用此工具。')
        if (!await cadOperationsEnabled()) throw new ToolContextUnavailableError('请先在技能页启用 CAD Operations。')
        const session = agent.session
        const work = join(root, createHash('sha256').update(session.id).digest('hex').slice(0, 32))
        await mkdir(work, { recursive: true })
        const workspace = await realpath(work)
        if (operation === 'import_attachment') {
          const ref = selectAttachment(session, target ?? '', digest)
          const chunks = []
          let bytes = 0
          for await (const chunk of scope.attachments.readFileStream(ref, signal)) {
            bytes += chunk.byteLength
            if (bytes > ref.bytes) throw new Error('附件长度不一致。')
            chunks.push(chunk)
          }
          if (bytes !== ref.bytes) throw new Error('附件长度不一致。')
          const extension = /\.[a-z0-9]{1,12}$/iu.exec(ref.name)?.[0] ?? ''
          const file = join(workspace, 'uploads', `input-${randomUUID()}${extension}`)
          await mkdir(join(workspace, 'uploads'), { recursive: true })
          await writeFile(file, Buffer.concat(chunks), { flag: 'wx', signal })
          return JSON.stringify({ path: file })
        }
        const manifest = await readFile(join(runtime, 'runtime.json'), 'utf8')
          .then(value => runtimeManifest.safeParse(JSON.parse(value))).catch(() => undefined)
        if (!manifest?.success) throw new ToolContextUnavailableError('当前桌面载荷缺少 CAD Operations 2.18.1，请更新 Windows 安装包。')
        const python = join(runtime, 'dependencies', 'python', 'python.exe')
        if (operation === 'list' || operation === 'describe') {
          const tools = await listCadOperations(python, workspace, signal)
          if (operation === 'list') return JSON.stringify(tools.map(({ name, description }) => ({ name, description })))
          const selected = tools.find(tool => tool.name === target)
          if (!selected) throw new ToolArgsError(['用 list 查看桌面端可用工具。'])
          return JSON.stringify(selected)
        }
        const result = await executeCadOperation(python, workspace, target ?? '', parseArguments(argumentsJson ?? '{}'), signal)
        const files = await generatedFiles(workspace, result)
        for (const file of files) scope.workspaceFiles.hostFiles.register(file)
        const links = files.map(file => `[${basename(file)}](<${file.replaceAll('\\', '/').replace(/[%#?&<>]/gu, encodeURIComponent)}>)`)
        return [JSON.stringify(result).slice(0, 32_000), ...links].join('\n')
      },
    })), 'HALV CAD Operations')
  })
}
