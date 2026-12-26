import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { drawingSkillEnabled } from '../src/cad-draft-tool.ts'

it('gates direct drafting and PDF tools on the active package after management takes over', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cad-drawing-gate-'))
  const active = join(root, 'active')
  const skillId = 'omnicad-drafting'
  const flag = join(root, 'disabled')
  const tools = ['halv_cad_draft', 'halv_read_cad_pdf', 'halv_restore_cad_pdf', 'halv_prepare_cad_restore']
  const states = () => Promise.all(tools.map(tool => drawingSkillEnabled(tool)))
  vi.stubEnv('HALV_DESKTOP_DRAFT_DISABLED_FILE', flag)
  vi.stubEnv('HALV_DESKTOP_MANAGED_SKILLS', active)
  vi.stubEnv('HALV_DESKTOP_MANAGED_SKILL_IDS', root)
  try {
    expect(await states()).toEqual(tools.map(() => true))
    await writeFile(flag, '')
    expect(await states()).toEqual(tools.map(() => false))
    await rm(flag)
    await writeFile(join(root, skillId), '')
    expect(await states()).toEqual(tools.map(() => false))
    const dir = join(active, skillId)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'skill.json'), JSON.stringify({
      schemaVersion: 1, skillId, version: '1.0.1', runtime: { kind: 'host-tool', tools: tools.slice(0, 3) },
    }))
    expect(await states()).toEqual(tools.map(() => true))
    await rm(dir, { recursive: true })
    expect(await states()).toEqual(tools.map(() => false))
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
