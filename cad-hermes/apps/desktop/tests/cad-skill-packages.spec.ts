import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { requestCadManagement } from '../src/cad-management.ts'
import { CadSkillPackages } from '../src/cad-skill-packages.ts'
import { skillCatalog } from '../src/cad-skill-groups.ts'

vi.mock('../src/cad-management.ts', () => ({ requestCadManagement: vi.fn() }))

it('exposes six business skills for the eleven published packages and keeps extensions separate', () => {
  const ids = ['cad', 'engineering-drawing', 'fea', 'implicits', 'omnicad-drafting', 'parametric-modeling',
    'pcb', 'print3d', 'render', 'robot-simulation', 'sendcutsend', 'extra']
  const rows = skillCatalog(ids.map(skillId => ({ skillId, name: skillId, description: '', enabled: true })))
  expect(rows.map(row => row.skillId)).toEqual(['cad', 'omnicad-drafting', 'fea', 'pcb', 'print3d', 'render', 'extra'])
  expect(rows[0]?.aliases).toEqual(['parametric-modeling', 'implicits'])
  expect(rows[1]?.aliases).toEqual(['engineering-drawing'])
})

it('keeps mixed preferences, rolls back failed additions, and toggles the group through any published id', async () => {
  const root = await mkdtemp(join(tmpdir(), 'halv-group-'))
  try {
    const origin = new URL('https://halv.example')
    const flag = join(root, 'disabled')
    const packages = new CadSkillPackages(root, '1.0.0')
    const archives = new Map<string, Buffer>()
    const releases = ['cad', 'implicits', 'parametric-modeling', 'omnicad-drafting'].map(skillId => {
      const manifest = { schemaVersion: 1, skillId, version: '1.0.0', name: skillId, description: skillId,
        minClientVersion: '0.0.1', entry: 'SKILL.md', runtime: { kind: 'instructions', tools: [] } }
      const bytes = Buffer.from(zipSync({ 'SKILL.md': strToU8(skillId), 'skill.json': strToU8(JSON.stringify(manifest)) }))
      archives.set(skillId, bytes)
      return { manifest, sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length }
    })
    let fail = true
    vi.mocked(requestCadManagement).mockImplementation(async (_origin, path) => {
      if (path.endsWith('skill-packages')) return Response.json(releases)
      const id = path.split('/').at(-2)!
      if (fail && id === 'parametric-modeling') throw new Error('download failed')
      return new Response(new Uint8Array(archives.get(id)!))
    })
    await mkdir(join(root, 'preferences'))
    await writeFile(join(root, 'preferences', 'cad'), '')
    const catalog = (enabled?: boolean) => packages.catalog(origin, flag,
      enabled === undefined ? undefined : { id: 'implicits', enabled })
    expect((await catalog())[0]).toMatchObject({ enabled: true, inactive: ['parametric-modeling', 'implicits'] })
    const partial = (await catalog(true))[0]
    expect(partial).toMatchObject({ enabled: true, skillId: 'cad', aliases: [], error: undefined })
    expect(partial?.warning).toContain('parametric-modeling')
    expect(await readdir(packages.active)).toEqual(['cad'])
    fail = false
    expect((await catalog(true))[0]).toMatchObject({ enabled: true, inactive: [] })
    expect((await readdir(packages.active)).sort()).toEqual(['cad', 'implicits', 'parametric-modeling'])
    releases.pop()
    expect(await catalog()).toHaveLength(1)
    await Promise.all([catalog(true), catalog(false)])
    expect(await readdir(packages.active)).toEqual([])
    expect(await readdir(join(root, 'preferences'))).toEqual([])
    expect((await catalog())[0]?.enabled).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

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
