import { execFile } from 'node:child_process'
import { extname } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { restoreMissingWindowsShx } from './cad-shx-fonts.ts'

const run = promisify(execFile)
const script = 'import json, os, sys; os.environ["HOME"] = sys.argv[3]; import cadpeek; print(json.dumps({"inspect": cadpeek.inspect_cad, "stats": cadpeek.stats_drawing}[sys.argv[1]](sys.argv[2])))'

export async function analyzeMaiyulaoDrawing(path: string, operation: 'inspect' | 'stats'): Promise<string> {
  if (!['.dwg', '.dxf'].includes(extname(path).toLowerCase())) throw new Error('请选择 DWG 或 DXF 图纸。')
  try {
    const home = process.env.HOME || homedir()
    const read = async (mode: 'inspect' | 'stats') => {
      const { stdout } = await run('uv', ['run', '--no-project', '--isolated', '--with', 'maiyulao-cad==12.0.0',
        'python', '-I', '-c', script, mode, path, home], {
        timeout: 120_000, maxBuffer: 1024 * 1024, windowsHide: true,
      })
      const result: unknown = JSON.parse(stdout)
      if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) {
        throw new Error('上游未返回成功的图纸分析结果')
      }
      return result
    }
    const inspection = await read('inspect')
    const restored = 'missing_shx_fonts' in inspection && await restoreMissingWindowsShx(home, inspection.missing_shx_fonts)
    const result = operation === 'inspect' && !restored ? inspection : await read(operation)
    return JSON.stringify(result)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('缺少 uv，请安装 uv 并重启桌面端。')
    throw new Error('图纸识读失败，请检查图纸和本机 uv 环境。', { cause: error })
  }
}
