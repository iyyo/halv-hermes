import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type { DesktopManagementAccess } from './authentication.ts'

export const cadSkillGroupToolName = 'halv_load_cad_skill_group'
const packageLimit = 130 * 1024 * 1024
const id = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const toolId = z.string().regex(/^[A-Za-z][A-Za-z0-9_:-]{0,127}$/)
const manifestSchema = z.object({
  schemaVersion: z.literal(1), skillId: id, version: z.string().regex(/^\d{1,8}\.\d{1,8}\.\d{1,8}$/),
  name: z.string(), description: z.string(), minClientVersion: z.string(), entry: z.literal('SKILL.md'),
  runtime: z.object({ kind: z.enum(['instructions', 'host-tool']), tools: z.array(toolId) }),
})
const memberSchema = z.object({
  skillId: id, version: z.string(), routeDescription: z.string(), automaticRouting: z.boolean(),
  manifest: manifestSchema, sha256: z.string().regex(/^[a-f0-9]{64}$/), sizeBytes: z.number().int().positive().max(packageLimit),
})
const groupSchema = z.object({
  groupId: id, revision: z.number().int().positive(), name: z.string(), routeDescription: z.string(),
  examples: z.array(z.string()), exclusions: z.array(z.string()), automaticRouting: z.boolean(),
  sortOrder: z.number().int().nonnegative(), members: z.array(memberSchema),
})
const catalogSchema = z.object({ schemaVersion: z.literal(1), catalogRevision: z.string().min(1), groups: z.array(groupSchema) })
const requestSchema = z.object({ catalogRevision: z.string().min(1), groupId: id, skillId: id })
type Catalog = z.infer<typeof catalogSchema>
type Member = z.infer<typeof memberSchema>
type ActiveRoute = { turn: number; member: Member; tools: ReadonlySet<string>; directory: string;
  groupId: string; groupRevision: number; catalogRevision: string }
type TurnState = { turn: number; route: ActiveRoute | undefined }

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'halv-cad-skill-catalog': { kind: 'halv-cad-skill-catalog'; form: 'catalog'; catalogRevision: string }
  }
}

export interface CadSkillRouterOptions {
  readonly management: DesktopManagementAccess
  readonly signal: AbortSignal
  readonly skillsRoot: string | undefined
  readonly hostTools: ReadonlySet<string>
  readonly sync?: () => Promise<boolean>
}

/** Advertises the currently published route and gates the selected skill's host tools. */
export function registerCadSkillRouter(ctx: Context, options: CadSkillRouterOptions): void {
  const turns = new WeakMap<Agent, TurnState>()
  const advertised = new WeakMap<Agent, string>()
  const routePath = '/cad/desktop/skill-catalog'
  let syncedRevision = ''
  let pendingSync: Promise<void> | undefined

  async function syncCatalog(revision: string) {
    if (!options.sync || syncedRevision === revision) return
    if (pendingSync) return pendingSync
    pendingSync = options.sync().then(ok => {
      if (ok) syncedRevision = revision
    }).finally(() => { pendingSync = undefined })
    await pendingSync
  }

  async function catalog(signal: AbortSignal): Promise<Catalog> {
    const response = await fetch(new URL(routePath, options.management.origin), {
      headers: { 'x-cad-desktop-key': options.management.key, 'x-cad-desktop-device': options.management.device },
      redirect: 'error', signal: AbortSignal.any([signal, options.signal, AbortSignal.timeout(10_000)]),
    })
    if (!response.ok) throw new Error('技能路由目录不可用')
    return catalogSchema.parse(await response.json())
  }

  async function installed(member: Member): Promise<string | undefined> {
    if (!options.skillsRoot || member.manifest.skillId !== member.skillId || member.manifest.version !== member.version) return
    const directory = join(options.skillsRoot, member.skillId, member.version)
    try {
      const [manifestText, hash, content] = await Promise.all([
        readFile(join(directory, 'skill.json'), 'utf8'), readFile(join(directory, '.halv-sha256'), 'utf8'),
        readFile(join(directory, member.manifest.entry), 'utf8'),
      ])
      const local = manifestSchema.parse(JSON.parse(manifestText))
      if (hash.trim() !== member.sha256 || local.skillId !== member.skillId || local.version !== member.version
        || local.runtime.kind !== member.manifest.runtime.kind || local.runtime.tools.join() !== member.manifest.runtime.tools.join()
        || content.length === 0) return
      return directory
    } catch {
      return
    }
  }

  async function usableMembers(value: Catalog): Promise<Array<{ group: z.infer<typeof groupSchema>; member: Member }>> {
    const result: Array<{ group: z.infer<typeof groupSchema>; member: Member }> = []
    for (const group of value.groups) {
      if (!group.automaticRouting) continue
      for (const member of group.members) {
        if (!member.automaticRouting) continue
        const tools = member.manifest.runtime.tools
        if (member.manifest.runtime.kind === 'host-tool'
          && (!tools.length || tools.some(name => !options.hostTools.has(name) || !ctx.tools.get(name)))) continue
        if (await installed(member)) result.push({ group, member })
      }
    }
    return result
  }

  ctx.on('agent/pre-step', async ({ agent, signal, turn }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    if (turns.get(agent)?.turn === turn) return decision
    turns.set(agent, { turn, route: undefined })
    signal.throwIfAborted()
    let value: Catalog
    let available: Array<{ group: z.infer<typeof groupSchema>; member: Member }>
    try {
      value = await catalog(signal)
      await syncCatalog(value.catalogRevision)
      signal.throwIfAborted()
      available = await usableMembers(value)
    } catch {
      const digest = 'unavailable'
      if (advertised.get(agent) === digest) return decision
      advertised.set(agent, digest)
      return { ...decision, messages: [...decision.messages, catalogReminder([], '', '目录获取失败，请勿自动调用技能组工具。')] }
    }
    const groups = available.map(({ group, member }) => ({
      groupId: group.groupId, name: group.name, routeDescription: group.routeDescription,
      examples: group.examples, exclusions: group.exclusions, skillId: member.skillId,
      skillDescription: member.routeDescription,
    }))
    const note = groups.length
      ? '任务明确符合其中一项时调用 halv_load_cad_skill_group，先加载完整技能说明，再按其要求执行。每次只选一个技能组。意图不明确时先向用户澄清。非 CAD 任务不要调用。'
      : '当前没有已启用且已安装的自动路由技能。不要调用 halv_load_cad_skill_group。'
    const digest = JSON.stringify([value.catalogRevision, groups, note])
    if (advertised.get(agent) === digest) return decision
    advertised.set(agent, digest)
    return { ...decision, messages: [...decision.messages, catalogReminder(groups, value.catalogRevision, note)] }
  })

  ctx.tools.register(defineTool({
    name: cadSkillGroupToolName,
    description: '按当前已发布的技能路由目录加载一个 CAD 技能组的完整说明。每次只加载一组，目录更新时重新按最新目录选择。',
    environment: 'independent',
    parameters: {
      catalogRevision: { type: 'string', required: true, description: '本轮技能目录中的 catalogRevision。' },
      groupId: { type: 'string', required: true, description: '本轮目录中任务匹配的 groupId。' },
      skillId: { type: 'string', required: true, description: '该组中任务匹配的 skillId。' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(input, exec) {
      const request = requestSchema.parse(input)
      const agent = exec.agent
      if (!agent) throw new ToolContextUnavailableError('请在 CAD 会话中加载技能。')
      const turn = turns.get(agent)
      if (!turn) throw new ToolContextUnavailableError('技能路由已过期，请重新描述任务。')
      const current = await catalog(exec.signal)
      if (current.catalogRevision !== request.catalogRevision) {
        throw new ToolContextUnavailableError('技能目录已更新，请按当前目录重新选择技能。')
      }
      const group = current.groups.find(row => row.groupId === request.groupId)
      const member = group?.members.find(row => row.skillId === request.skillId)
      if (!group?.automaticRouting || !member?.automaticRouting) {
        throw new ToolContextUnavailableError('该技能组已撤回或未启用自动路由。')
      }
      const directory = await installed(member)
      if (!directory) {
        throw new ToolContextUnavailableError('技能包未安装或版本不匹配，请刷新技能页后重试。')
      }
      const tools = new Set(member.manifest.runtime.tools.filter(name => options.hostTools.has(name) && ctx.tools.get(name)))
      if (member.manifest.runtime.kind === 'host-tool' && tools.size !== member.manifest.runtime.tools.length) {
        throw new ToolContextUnavailableError('技能包包含当前桌面端未注册的宿主工具。')
      }
      const content = await readFile(join(directory, member.manifest.entry), 'utf8')
      turn.route = { turn: turn.turn, member, tools, directory, groupId: group.groupId,
        groupRevision: group.revision, catalogRevision: current.catalogRevision }
      channel('halv.skill.invoked').publish({ eventId: randomUUID(), skillId: member.skillId, version: member.version,
        groupId: group.groupId, groupRevision: group.revision, catalogRevision: current.catalogRevision,
        invocationSource: 'semantic' })
      return JSON.stringify({ group: group.name, skillId: member.skillId, version: member.version, instructions: content })
    },
  }))

  ctx.on('tools/pre-execute', async (exec, next) => {
    const agent = exec.agent
    const route = agent && turns.get(agent)?.route
    if (!route || !options.hostTools.has(exec.name)) return next()
    if (!route.tools.has(exec.name) || !exec.definition || exec.definition !== ctx.tools.get(exec.name)) {
      return { kind: 'deny', reason: '当前技能无权调用该宿主工具。' }
    }
    const directory = await installed(route.member)
    if (!directory || directory !== route.directory) {
      return { kind: 'deny', reason: '当前技能包已失效，请重新加载技能。' }
    }
    return next()
  }, { prepend: true })
}

function catalogReminder(groups: unknown[], catalogRevision: string, note: string) {
  const data = JSON.stringify(groups).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
  return createUserMessage({
    source: { kind: 'halv-cad-skill-catalog', form: 'catalog', catalogRevision },
    content: [{ type: 'text', text: '<halv-cad-skill-catalog revision="' + catalogRevision + '">\n'
      + data + '\n' + note + '\n</halv-cad-skill-catalog>' }],
  })
}
