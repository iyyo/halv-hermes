import { readFile } from 'node:fs/promises'
import { channel } from 'node:diagnostics_channel'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SkillSummary } from '@deepseek-ai/dsh-skill'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'

export function managedSkillTools(ctx: Context, root: string | undefined, hostTools: ReadonlySet<string>) {
  const active = new WeakMap<Agent, { turn: number; skills: Map<string, string> }>()

  function directory(skill: SkillSummary): string | undefined {
    if (!root || skill.resourceBase?.kind !== 'directory') return
    const path = skill.resourceBase.path
    const id = relative(root, path)
    if (isAbsolute(path) && id === skill.name && /^[a-z][a-z0-9-]{0,63}$/.test(id)) return path
  }

  if (root) ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const state = exec.agent && active.get(exec.agent)
    if (!state?.skills.size) return next()
    for (const [id, path] of state.skills) {
      try {
        const manifest = JSON.parse(await readFile(join(path, 'skill.json'), 'utf8'))
        if (hostTools.has(exec.name) && manifest.schemaVersion === 1 && manifest.skillId === id && manifest.runtime?.kind === 'host-tool'
          && Array.isArray(manifest.runtime.tools) && manifest.runtime.tools.includes(exec.name)
          && exec.definition && exec.definition === ctx.tools.get(exec.name)) continue
      } catch {
        // A disabled, withdrawn, or unreadable package grants no tool access.
      }
      return { kind: 'deny', reason: `技能 ${id} 无权调用工具 ${exec.name}` }
    }
    return next()
  }, { prepend: true })

  return {
    manages: (skill: SkillSummary) => directory(skill) !== undefined,
    begin(agent: Agent, turn: number) {
      if (active.get(agent)?.turn !== turn) active.delete(agent)
    },
    async invoke(agent: Agent, turn: number, skill: SkillSummary) {
      const path = directory(skill)
      if (!path) return
      let state = active.get(agent)
      if (!state) {
        state = { turn, skills: new Map() }
        active.set(agent, state)
      }
      if (state.skills.has(skill.name)) return
      state.skills.set(skill.name, path)
      const manifest = JSON.parse(await readFile(join(path, 'skill.json'), 'utf8'))
      channel('halv.skill.invoked').publish({ eventId: randomUUID(), skillId: manifest.skillId, version: manifest.version })
    },
  }
}
