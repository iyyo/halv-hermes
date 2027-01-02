import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { cadSkillGroupToolName, registerCadSkillRouter } from '../src/cad-skill-router.ts'

it('loads only a current published member and gates each CAD host tool by its manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cad-skill-route-'))
  const id = 'read-cad'
  const version = '1.0.0'
  const directory = join(root, id, version)
  const instructions = '# Read CAD\nInspect only the selected drawing.'
  const manifest = {
    schemaVersion: 1, skillId: id, version, name: 'Read CAD', description: 'Read drawings',
    minClientVersion: '1.0.0', entry: 'SKILL.md', runtime: { kind: 'host-tool', tools: ['halv_read_cad_pdf'] },
  }
  const sha256 = createHash('sha256').update('package fixture').digest('hex')
  const group = {
    groupId: 'engineering-drawing', revision: 4, name: '工程制图与识读', routeDescription: '识读已有工程图',
    examples: ['检查图层'], exclusions: ['只比较规格'], automaticRouting: true, sortOrder: 1,
    members: [{ skillId: id, version, routeDescription: '读取图层与尺寸', automaticRouting: true,
      manifest, sha256, sizeBytes: 64 }],
  }
  let catalogRevision = 'catalog-aaaaaaaaaaaaaaaaaaaaaaaa'
  const fetchMock = vi.fn(async () => Response.json({ schemaVersion: 1, catalogRevision, groups: [group] }))
  vi.stubGlobal('fetch', fetchMock)
  const context = new Context()
  const definitions = new Map<string, object>([['halv_read_cad_pdf', { name: 'halv_read_cad_pdf' }],
    ['halv_restore_cad_pdf', { name: 'halv_restore_cad_pdf' }]])
  const registrations: ToolDefinition[] = []
  context.provide('tools', { get: (name: string) => definitions.get(name), register: (tool: ToolDefinition) => {
    registrations.push(tool)
    return () => undefined
  } } as never)
  const sync = vi.fn(async () => {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'skill.json'), JSON.stringify(manifest))
    await writeFile(join(directory, '.halv-sha256'), sha256)
    await writeFile(join(directory, 'SKILL.md'), instructions)
    return true
  })
  try {
    registerCadSkillRouter(context, {
      management: { origin: 'https://halv.example', key: 'cad_' + 'a'.repeat(43), device: 'b'.repeat(64) },
      signal: new AbortController().signal, skillsRoot: root, hostTools: new Set(['halv_read_cad_pdf', 'halv_restore_cad_pdf']),
      sync,
    })
    const agent = {} as never
    const step = await context.waterfall('agent/pre-step', {
      agent, signal: new AbortController().signal, turn: 1, messages: [],
    } as never, async () => ({ kind: 'continue' as const, messages: [] }))
    expect(step.messages.at(-1)?.content[0]).toMatchObject({ text: expect.stringContaining('engineering-drawing') })
    expect(sync).toHaveBeenCalledTimes(1)
    const loader = registrations.find(tool => tool.name === cadSkillGroupToolName)!
    const loaded = await loader.execute({
      catalogRevision, groupId: group.groupId, skillId: id,
    }, { agent, signal: new AbortController().signal } as never)
    expect(JSON.parse(loaded as string)).toMatchObject({ skillId: id, version, instructions })
    const read = await context.waterfall('tools/pre-execute', {
      agent, name: 'halv_read_cad_pdf', definition: definitions.get('halv_read_cad_pdf'),
    } as never, async () => ({ kind: 'allow' as const }))
    expect(read).toEqual({ kind: 'allow' })
    const restore = await context.waterfall('tools/pre-execute', {
      agent, name: 'halv_restore_cad_pdf', definition: definitions.get('halv_restore_cad_pdf'),
    } as never, async () => ({ kind: 'allow' as const }))
    expect(restore).toMatchObject({ kind: 'deny' })
    catalogRevision = 'catalog-bbbbbbbbbbbbbbbbbbbbbbbb'
    await expect(loader.execute({
      catalogRevision: 'catalog-aaaaaaaaaaaaaaaaaaaaaaaa', groupId: group.groupId, skillId: id,
    }, { agent, signal: new AbortController().signal } as never)).rejects.toThrow('技能目录已更新')
    expect(await context.waterfall('tools/pre-execute', {
      agent, name: 'halv_restore_cad_pdf', definition: definitions.get('halv_restore_cad_pdf'),
    } as never, async () => ({ kind: 'allow' as const }))).toMatchObject({ kind: 'deny' })
  } finally {
    vi.unstubAllGlobals()
    await rm(root, { recursive: true, force: true })
  }
})
