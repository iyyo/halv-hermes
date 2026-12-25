import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { requestCadManagement } from '../src/cad-management.ts'
import { CadSkillPackages } from '../src/cad-skill-packages.ts'

vi.mock('../src/cad-management.ts', () => ({ requestCadManagement: vi.fn() }))

it('uses the published modeling name and removes the installed skill on withdrawal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'halv-skill-packages-'))
  try {
    const source = new URL('../../../skills/parametric-modeling/', import.meta.url)
    const [metadata, instructions] = await Promise.all([
      readFile(new URL('skill.json', source), 'utf8'),
      readFile(new URL('SKILL.md', source), 'utf8'),
    ])
    const manifest = JSON.parse(metadata)
    const bytes = Buffer.from(zipSync({ 'SKILL.md': strToU8(instructions), 'skill.json': strToU8(metadata) }))
    const release = {
      manifest,
      sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length,
    }
    let published = true
    vi.mocked(requestCadManagement).mockImplementation(async (_origin, path) =>
      path.endsWith('/' + manifest.skillId + '/' + manifest.version)
        ? new Response(bytes)
        : Response.json(published ? [release] : []))
    const packages = new CadSkillPackages(root, '0.0.1')
    const origin = new URL('https://halv.example')
    expect(await packages.refresh(origin)).toMatchObject([{ enabled: false }])
    expect(await readdir(packages.active)).toEqual([])
    expect(await packages.refresh(origin, { id: manifest.skillId, enabled: true }))
      .toMatchObject([{ enabled: true, name: '三维建模' }])
    expect(await readdir(packages.active)).toEqual([manifest.skillId])
    expect(await readFile(join(packages.active, manifest.skillId, 'SKILL.md'), 'utf8')).toBe(instructions)
    manifest.name = '三维工程建模'
    expect(await packages.refresh(origin)).toMatchObject([{ enabled: true, name: '三维工程建模' }])
    published = false
    expect(await packages.refresh(origin)).toEqual([])
    expect(await readdir(packages.active)).toEqual([])
    published = true
    expect(await packages.refresh(origin)).toMatchObject([{ enabled: true }])
    expect(await packages.refresh(origin, { id: manifest.skillId, enabled: false })).toMatchObject([{ enabled: false }])
    expect(await readdir(packages.active)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
