import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import extract from 'extract-zip'

const asset = 'maiyulao-cad-v13.1.0-windows-x86_64.zip'
const url = 'https://github.com/daugf2527/maiyulao-cad/releases/download/v13.1.0/' + asset
const sha256 = 'b16ed3f8b23074da9bd616d218eac728d3216384932f89a96ce3d57706aaaf7d'
const executableHash = 'b3b699bbf241846388f270dbb9783cc1b168af2d86d2b74aac9f7645bcf91f79'

/** Install the pinned upstream Windows CLI atomically in the desktop runtime cache. */
export async function maiyulaoCli(signal: AbortSignal) {
  const local = process.env.LOCALAPPDATA
  if (process.platform !== 'win32' || process.arch !== 'x64' || !local) {
    throw new Error('Maiyulao CAD 命令行导出需要 Windows x64。')
  }
  const root = join(local, 'HALV-CAD', 'cad-runtimes')
  const target = join(root, 'maiyulao-13.1.0')
  const exe = join(target, 'maiyulao-cad.exe')
  const installed = async () => {
    const binary = await readFile(exe).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    })
    if (!binary) return false
    if (createHash('sha256').update(binary).digest('hex') !== executableHash) throw new Error('Maiyulao CAD 程序校验失败。')
    return true
  }
  if (await installed()) return exe
  await mkdir(root, { recursive: true })
  const stage = await mkdtemp(join(root, 'maiyulao-'))
  try {
    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error('下载 Maiyulao CAD 失败，HTTP ' + String(response.status))
    const data = new Uint8Array(await response.arrayBuffer())
    if (createHash('sha256').update(data).digest('hex') !== sha256) throw new Error('Maiyulao CAD 安装包校验失败。')
    const zip = join(stage, asset)
    const dir = join(stage, 'runtime')
    await writeFile(zip, data)
    await extract(zip, { dir })
    const binary = await readFile(join(dir, 'maiyulao-cad.exe'))
    if (createHash('sha256').update(binary).digest('hex') !== executableHash) throw new Error('Maiyulao CAD 程序校验失败。')
    try {
      await rename(dir, target)
    } catch (error) {
      if (!await installed()) throw error
    }
    return exe
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
