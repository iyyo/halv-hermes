import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import extract from 'extract-zip'
import * as semver from 'semver'
import { requestCadManagement } from './cad-management.ts'
import { skillCatalog, skillMembers } from './cad-skill-groups.ts'

const catalogPath = '/cad/desktop/skill-packages'
const maxArchiveSize = 130 * 1024 * 1024
const idPattern = /^[a-z][a-z0-9-]{0,63}$/
const versionPattern = /^\d{1,8}\.\d{1,8}\.\d{1,8}$/
type Toggle = { id: string; enabled: boolean }
const drafting = 'omnicad-drafting'

type Release = {
  manifest: {
    schemaVersion: number
    skillId: string
    version: string
    name: string
    description: string
    minClientVersion: string
    entry: string
    runtime: { kind: string; tools: string[] }
  }
  sha256: string
  sizeBytes: number
}

function compatible(release: Release, clientVersion: string): boolean {
  const spec = release?.manifest
  return spec?.schemaVersion === 1 && idPattern.test(spec.skillId) && versionPattern.test(spec.version)
    && typeof spec.name === 'string' && typeof spec.description === 'string'
    && spec.entry === 'SKILL.md' && !!semver.valid(spec.minClientVersion) && !!semver.valid(clientVersion)
    && semver.gte(clientVersion, spec.minClientVersion) && /^[a-f0-9]{64}$/.test(release.sha256)
    && Number.isSafeInteger(release.sizeBytes) && release.sizeBytes > 0 && release.sizeBytes <= maxArchiveSize
    && Array.isArray(spec.runtime?.tools)
    && ((spec.runtime.kind === 'instructions' && spec.runtime.tools.length === 0)
      || (spec.runtime.kind === 'host-tool' && spec.runtime.tools.length > 0
        && spec.runtime.tools.every(tool => typeof tool === 'string' && /^[a-zA-Z][a-zA-Z0-9_:-]{0,127}$/.test(tool))))
}

export class CadSkillPackages {
  readonly active: string
  readonly managedIds: string
  private readonly preferences: string
  private pending: Promise<unknown> = Promise.resolve()

  constructor(private readonly root: string, private readonly clientVersion: string) {
    this.active = join(root, 'active')
    this.managedIds = join(root, 'managed-ids')
    this.preferences = join(root, 'preferences')
  }

  private enqueue<T>(task: () => Promise<T>) {
    const operation = this.pending.then(task)
    this.pending = operation.catch(() => undefined)
    return operation
  }

  refresh(origin: URL, toggle?: Toggle) {
    return this.enqueue(() => this.reconcile(origin, toggle))
  }

  /** Both the skill manager and composer consume this same catalog. */
  catalog(origin: URL | undefined, flag: string, toggle?: Toggle) {
    return this.enqueue(async () => {
      const drawing = toggle && skillMembers(toggle.id).includes(drafting)
      const rows = origin ? await this.reconcile(origin, toggle, true) : []
      // Once managed, withdrawal must not resurrect the bundled drawing tool.
      const managed = await access(join(this.managedIds, drafting)).then(() => true, missing)
      if (managed) return skillCatalog(rows)
      if (drawing && !rows.some(row => row.error && skillMembers(row.skillId).includes(drafting))) {
        if (toggle.enabled) await rm(flag, { force: true })
        else await writeFile(flag, '')
      }
      const disabled = await access(flag).then(() => true, missing)
      return skillCatalog([{ skillId: drafting, name: 'CAD 图纸', description: '生成可编辑的 CAD 图纸。',
        enabled: !disabled, builtin: true }, ...rows])
    })
  }

  private async reconcile(origin: URL, toggle?: Toggle, allowBuiltin = false) {
    if (toggle && !idPattern.test(toggle.id)) throw new Error('技能标识无效')
    await Promise.all([this.active, this.preferences, this.managedIds].map(path => mkdir(path, { recursive: true })))
    const targets = new Set(toggle ? skillMembers(toggle.id) : [])
    const response = await requestCadManagement(origin, catalogPath)
    const input: unknown = await response.json()
    if (!Array.isArray(input)) throw new Error('技能目录格式无效')
    const releases = (input as Release[]).filter(release => compatible(release, this.clientVersion))
    const ids = new Set(releases.map(release => release.manifest.skillId))
    for (const id of ids) await writeFile(join(this.managedIds, id), '')
    if (toggle && !toggle.enabled) await this.disable(targets)
    const preferences = new Set(await readdir(this.preferences))
    for (const id of await readdir(this.active)) {
      if (!ids.has(id) || !preferences.has(id)) await rm(join(this.active, id), { recursive: true, force: true })
    }
    if (toggle?.enabled && !ids.has(toggle.id) && !(allowBuiltin && toggle.id === drafting
      && !await access(join(this.managedIds, drafting)).then(() => true, missing))) {
      throw new Error('该技能已下架或与当前客户端不兼容')
    }
    const rows = []
    const newlyEnabled: string[] = []
    for (const release of releases) {
      const { skillId, version, name, description } = release.manifest
      const enabled = preferences.has(skillId) || (targets.has(skillId) && toggle?.enabled === true)
      let error: string | undefined
      if (enabled) {
        try {
          await this.install(origin, release)
          if (!preferences.has(skillId)) newlyEnabled.push(skillId)
        } catch {
          error = '安装或更新失败，可刷新后重试'
        }
      }
      rows.push({ skillId, version, name, description, enabled: preferences.has(skillId) || (enabled && !error), error })
    }
    if (newlyEnabled.length) {
      const failed = rows.some(row => targets.has(row.skillId) && row.error)
      if (failed) {
        await this.disable(newlyEnabled)
        for (const row of rows) if (newlyEnabled.includes(row.skillId)) row.enabled = false
      } else {
        try {
          for (const id of newlyEnabled) await writeFile(join(this.preferences, id), '')
        } catch (error) {
          await this.disable(newlyEnabled)
          throw error
        }
      }
    }
    return rows
  }

  private async disable(ids: Iterable<string>) {
    for (const id of ids) {
      await rm(join(this.preferences, id), { force: true })
      await rm(join(this.active, id), { recursive: true, force: true })
    }
  }

  private async install(origin: URL, release: Release) {
    const { skillId, version } = release.manifest
    const target = join(this.active, skillId)
    const current = await readFile(join(target, '.halv-sha256'), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return ''
      throw error
    })
    if (current === release.sha256) return
    const stage = await mkdtemp(join(this.root, 'stage-'))
    const archive = join(stage, 'skill.zip')
    const files = join(stage, 'files')
    const previous = join(stage, 'previous')
    let keepBackup = false
    try {
      const response = await requestCadManagement(origin, `${catalogPath}/${skillId}/${version}`)
      const chunks: Uint8Array[] = []
      let size = 0
      if (!response.body) throw new Error('技能包为空')
      const reader = response.body.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > release.sizeBytes) throw new Error('技能包大小不符')
          chunks.push(value)
        }
      } finally {
        await reader.cancel()
      }
      const bytes = Buffer.concat(chunks)
      if (size !== release.sizeBytes || createHash('sha256').update(bytes).digest('hex') !== release.sha256)
        throw new Error('技能包校验失败')
      await writeFile(archive, bytes)
      let expanded = 0
      let entries = 0
      await extract(archive, { dir: files, onEntry: entry => {
        expanded += entry.uncompressedSize
        entries += 1
        const mode = entry.externalFileAttributes >>> 16
        if ((mode & 0o170000) === 0o120000 || expanded > maxArchiveSize || entries > 10001) throw new Error('技能包内容无效')
      } })
      const manifest = JSON.parse(await readFile(join(files, 'skill.json'), 'utf8')) as Release['manifest']
      if (!compatible({ ...release, manifest }, this.clientVersion) || manifest.skillId !== skillId || manifest.version !== version
        || manifest.runtime.kind !== release.manifest.runtime.kind || manifest.runtime.tools.join() !== release.manifest.runtime.tools.join())
        throw new Error('技能包清单不符')
      await readFile(join(files, 'SKILL.md'), 'utf8')
      await writeFile(join(files, '.halv-sha256'), release.sha256)
      const moved = await rename(target, previous).then(() => true, error => {
        if (error.code === 'ENOENT') return false
        throw error
      })
      try {
        await rename(files, target)
      } catch (error) {
        if (moved) {
          keepBackup = true
          await rename(previous, target)
          keepBackup = false
        }
        throw error
      }
    } finally {
      if (!keepBackup) await rm(stage, { recursive: true, force: true })
    }
  }
}

function missing(error: NodeJS.ErrnoException): false {
  if (error.code !== 'ENOENT') throw error
  return false
}
