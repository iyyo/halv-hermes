import { constants } from 'node:fs'
import { access, mkdtemp, readFile, realpath, rmdir, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'

const directory = z.string().min(1).max(4096).refine(isAbsolute)
const preferences = z.object({ selected: directory.nullable(), previous: z.array(directory) })
const unavailable = '图纸保存位置不可用，请检查文件夹权限或在通用设置中重新选择。'

/** Only the native picker may add a directory to the list used for historical results. */
export class CadOutputFolder {
  private settings: z.infer<typeof preferences> = { selected: null, previous: [] }
  private changing = false
  private readFailed = false

  private constructor(private readonly file: string, private readonly documents: string) {}

  static async load(userData: string, documents: string) {
    const output = new CadOutputFolder(join(userData, 'desktop', 'cad-output-folder.json'), documents)
    try {
      output.settings = preferences.parse(JSON.parse(await readFile(output.file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') output.readFailed = true
    }
    return output
  }

  get path() { return this.settings.selected ?? this.documents }

  get roots() { return [...new Set([this.documents, this.path, ...this.settings.previous])] }

  async writablePath(): Promise<string> {
    if (this.readFailed) throw new Error('图纸保存设置读取失败，请在通用设置中重新选择文件夹。')
    const path = this.path
    try {
      if (!(await stat(path)).isDirectory()) throw new Error()
      if (path !== this.documents && relative(path, await realpath(path)) !== '') throw new Error()
      await access(path, constants.W_OK)
      return path
    } catch {
      throw new Error(unavailable)
    }
  }

  async rootForFile(path: string) {
    const parent = dirname(dirname(path))
    const match = this.roots.find(candidate => relative(candidate, parent) === '')
    if (match && match !== this.documents) {
      if (relative(match, await realpath(match)) === '') return match
    } else {
      const documents = await realpath(this.documents)
      if (match || relative(documents, parent) === '') return documents
    }
    throw new Error('CAD 还原结果不属于本机输出目录。')
  }

  async status(error?: string) {
    if (!error) {
      try { await this.writablePath() } catch (failure) {
        error = failure instanceof Error ? failure.message : unavailable
      }
    }
    return { path: this.path, isDefault: !this.readFailed && this.settings.selected === null, error }
  }

  /** Without a picker the caller explicitly requested a reset. Cancellation has no side effects. */
  async change(pick?: (current: string) => Promise<string | undefined>) {
    if (this.changing) return this.status('正在更改图纸保存位置，请稍后重试。')
    this.changing = true
    try {
      const chosen = pick ? await pick(this.path) : this.documents
      if (!chosen) return await this.status()
      let selected: string | null
      try {
        const path = directory.parse(await realpath(chosen))
        // Windows access(W_OK) alone does not establish directory creation rights.
        const probe = await mkdtemp(join(path, '.halv-write-'))
        await rmdir(probe)
        selected = relative(this.documents, path) === '' ? null : path
      } catch {
        return await this.status('无法在所选文件夹中创建图纸，请选择可写的文件夹。')
      }
      const previous = this.roots.filter(path => path !== this.documents && path !== selected)
      const next = { selected, previous }
      await writeFileAtomic(this.file, JSON.stringify(next), { mode: 0o600, dirMode: 0o700 })
      this.settings = next
      this.readFailed = false
      return { path: this.path, isDefault: selected === null }
    } catch {
      return await this.status('图纸保存位置设置失败，请重试。')
    } finally {
      this.changing = false
    }
  }
}

export type DrawingRoot = string | CadOutputFolder

/** Pin a single destination before starting a delivery. */
export async function drawingPath(root: DrawingRoot) {
  return typeof root === 'string' ? root : root.writablePath()
}
