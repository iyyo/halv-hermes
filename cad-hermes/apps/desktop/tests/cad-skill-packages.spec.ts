import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { requestCadManagement } from '../src/cad-management.ts'
import { CadSkillPackages } from '../src/cad-skill-packages.ts'

vi.mock('../src/cad-management.ts', () => ({ requestCadManagement: vi.fn() }))

it('installs on enable, removes on withdrawal, and restores the user preference on republication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'halv-skill-packages-'))
  try {
    const manifest = {
        schemaVersion: 1, skillId: 'example', version: '1.0.0', name: 'Example', description: 'Example skill',
        minClientVersion: '0.2.3-alpha.4', entry: 'SKILL.md', runtime: { kind: 'instructions', tools: [] },
    }
    const bytes = Buffer.from(zipSync({ 'SKILL.md': strToU8('Example skill'), 'skill.json': strToU8(JSON.stringify(manifest)) }))
    const release = {
      manifest,
      sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length,
    }
    let published = true
    vi.mocked(requestCadManagement).mockImplementation(async (_origin, path) =>
      path.endsWith('/example/1.0.0') ? new Response(bytes) : Response.json(published ? [release] : []))
    const packages = new CadSkillPackages(root, '0.2.3-alpha.4')
    const origin = new URL('https://halv.example')
    expect(await packages.refresh(origin)).toMatchObject([{ enabled: false }])
    expect(await readdir(packages.active)).toEqual([])
    expect(await packages.refresh(origin, { id: 'example', enabled: true })).toMatchObject([{ enabled: true }])
    expect(await readdir(packages.active)).toEqual(['example'])
    expect(await readFile(join(packages.active, 'example', 'SKILL.md'), 'utf8')).toBe('Example skill')
    published = false
    expect(await packages.refresh(origin)).toEqual([])
    expect(await readdir(packages.active)).toEqual([])
    published = true
    expect(await packages.refresh(origin)).toMatchObject([{ enabled: true }])
    expect(await packages.refresh(origin, { id: 'example', enabled: false })).toMatchObject([{ enabled: false }])
    expect(await readdir(packages.active)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
