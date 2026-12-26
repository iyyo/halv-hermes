import { readFile } from 'node:fs/promises'
import { channel } from 'node:diagnostics_channel'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  isUserInvocable, managedGroups, type SkillDefinition, type SkillSummary, type SkillViewOptions,
} from '@deepseek-ai/dsh-skill'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'

type Member = { id: string; path: string; version: string }

export function managedSkillTools(ctx: Context, root: string | undefined, hostTools: ReadonlySet<string>) {
  const active = new WeakMap<Agent, { turn: number; skills: Map<string, Member[]> }>()
  const groups = managedGroups(root)

  async function permits(member: Member, tool: string) {
    try {
      const manifest = JSON.parse(await readFile(join(member.path, 'skill.json'), 'utf8'))
      return manifest.schemaVersion === 1 && manifest.skillId === member.id && manifest.version === member.version
        && manifest.runtime?.kind === 'host-tool' && Array.isArray(manifest.runtime.tools) && manifest.runtime.tools.includes(tool)
    } catch {
      return false
    }
  }

  if (root) ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const state = exec.agent && active.get(exec.agent)
    if (!state?.skills.size) return next()
    // Each selected business skill must independently authorize the exact host tool.
    for (const [id, members] of state.skills) {
      if (hostTools.has(exec.name) && exec.definition && exec.definition === ctx.tools.get(exec.name)
        && (await Promise.all(members.map(member => permits(member, exec.name)))).some(Boolean)) continue
      return { kind: 'deny', reason: `技能 ${id} 无权调用工具 ${exec.name}` }
    }
    return next()
  }, { prepend: true })

  return {
    manages: (skill: SkillSummary) => groups.directory(skill) !== undefined
      || (skill.source === 'bundled' && groups.hidesBundled(skill.name)),
    begin(agent: Agent, turn: number) {
      if (active.get(agent)?.turn !== turn) active.delete(agent)
    },
    async invoke(agent: Agent, turn: number, skill: SkillDefinition, lookup: SkillViewOptions, excluded: ReadonlySet<string>) {
      if (skill.source === 'bundled' && groups.hidesBundled(skill.name)) return []
      if (!groups.directory(skill)) return [skill]
      const group = groups.groupOf(skill)
      const ids = group?.ids ?? [skill.name]
      const key = ids[0]!
      let state = active.get(agent)
      if (!state) {
        state = { turn, skills: new Map() }
        active.set(agent, state)
      }
      if (state.skills.has(key)) return []
      const members: Member[] = []
      const definitions: SkillDefinition[] = []
      for (const id of ids) {
        if (excluded.has(id)) continue
        const loaded = id === skill.name ? skill : await ctx.skills.get(id, lookup)
        if (!loaded || !isUserInvocable(loaded)) continue
        const path = groups.directory(loaded)
        if (!path) continue
        const manifest = JSON.parse(await readFile(join(path, 'skill.json'), 'utf8'))
        if (manifest.schemaVersion !== 1 || manifest.skillId !== id) throw new Error('技能清单与安装目录不符')
        members.push({ id, path, version: manifest.version })
        definitions.push(loaded)
      }
      lookup.signal?.throwIfAborted()
      if (!members.length) return []
      state.skills.set(key, members)
      const primary = members.find((_, index) => definitions[index]?.source !== 'bundled')
      if (primary) channel('halv.skill.invoked').publish({ eventId: randomUUID(), skillId: primary.id, version: primary.version })
      return definitions
    },
  }
}
