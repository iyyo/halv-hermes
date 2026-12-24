import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { requestLocalCad } from './cad-local-request.ts'

export const maiyulaoCadToolName = 'halv_maiyulao_cad'

export function registerMaiyulaoCadTool(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: maiyulaoCadToolName,
    description: '通过桌面文件选择器打开本机 DWG/DXF，读取图纸概况或统计工程量。',
    environment: 'bound',
    parameters: {
      operation: { type: 'string', required: true, enum: ['inspect', 'stats'] },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, result) => [{ type: 'text', text: result }],
    },
    async execute({ operation }, exec) {
      const root = process.env.HALV_DESKTOP_MANAGED_SKILLS
      const manifest = root && await readFile(join(root, 'maiyulao-cad', 'skill.json'), 'utf8')
        .then(value => JSON.parse(value)).catch(() => null)
      if (!manifest || manifest.skillId !== 'maiyulao-cad' || manifest.schemaVersion !== 1
        || manifest.runtime?.kind !== 'host-tool' || !Array.isArray(manifest.runtime.tools)
        || !manifest.runtime.tools.includes(maiyulaoCadToolName)) {
        throw new ToolContextUnavailableError('图纸识读技能未开启，请刷新技能目录后检查。')
      }
      return requestLocalCad('', exec.signal, exec.agent?.session?.id ?? '', operation === 'stats' ? 'maiyulao-stats' : 'maiyulao-inspect')
    },
  }))
}
