import { existsSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import type { SkillSummary } from './index.ts'

interface ManagedGroup {
  ids: string[]
  description: string
  bundledFallback?: string
}

/** Match only the desktop's own installed package directories, never workspace namesakes. */
function packageDirectory(skill: SkillSummary, root: string | undefined): string | undefined {
  if (!root || skill.resourceBase?.kind !== 'directory') return
  const path = skill.resourceBase.path
  if (isAbsolute(path) && relative(root, path) === skill.name && /^[a-z][a-z0-9-]{0,63}$/.test(skill.name)) return path
}

/** The desktop supplies the same ordered membership to discovery and explicit invocation. */
export function managedGroups(root: string | undefined) {
  const config = process.env.HALV_DESKTOP_SKILL_GROUPS
  const groups: ManagedGroup[] = root && config ? JSON.parse(config) : []
  const byName = new Map(groups.flatMap(group => group.ids.map(id => [id, group] as const)))
  const disabledBuiltins = process.env.HALV_DESKTOP_DISABLED_BUNDLED_SKILLS

  function managedOnly(name: string) {
    const group = byName.get(name)
    return !!group && group.bundledFallback !== name
  }

  function hidesBundled(name: string) {
    if (managedOnly(name)) return true
    if (disabledBuiltins && /^[a-z][a-z0-9-]{0,63}$/.test(name) && existsSync(join(disabledBuiltins, name))) return true
    if (byName.get(name)?.bundledFallback !== name) return false
    const disabled = process.env.HALV_DESKTOP_DRAFT_DISABLED_FILE
    const ids = process.env.HALV_DESKTOP_MANAGED_SKILL_IDS
    return (!!disabled && existsSync(disabled)) || (!!ids && existsSync(join(ids, name)))
  }

  function directory(skill: SkillSummary) {
    if (skill.source !== 'bundled') return packageDirectory(skill, root)
    if (byName.get(skill.name)?.bundledFallback !== skill.name || hidesBundled(skill.name)) return
    return packageDirectory(skill, process.env.HALV_DESKTOP_SKILL_DIR)
  }

  function groupOf(skill: SkillSummary) {
    return directory(skill) ? byName.get(skill.name) : undefined
  }

  return {
    directory,
    managedOnly,
    hidesBundled,
    groupOf,
    catalog(skills: SkillSummary[]): SkillSummary[] {
      if (!groups.length && !disabledBuiltins) return skills
      const installed = new Set(skills.filter(groupOf).map(skill => skill.name))
      return skills.flatMap(skill => {
        if (skill.source === 'bundled' && hidesBundled(skill.name)) return []
        const group = groupOf(skill)
        if (!group) return [skill]
        const available = group.ids.filter(id => installed.has(id))
        if (available[0] !== skill.name) return []
        return [available.length > 1 ? { ...skill, description: group.description } : skill]
      })
    },
  }
}
