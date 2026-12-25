import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { requestLocalCad } from './cad-local-request.ts'

export const parametricModelingToolName = 'halv_parametric_modeling'

export function registerParametricModelingTool(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: parametricModelingToolName,
    description: '查找、查看或调用本机三维建模、装配与工程图能力。',
    environment: 'bound',
    parameters: {
      operation: { type: 'string', required: true, enum: ['search', 'describe', 'execute'] },
      target: { type: 'string', required: true, description: '检索词或明确的工具名' },
      argumentsJson: { type: 'string', description: '执行工具时的 JSON 参数对象' },
      documentTargetJson: { type: 'string', description: '已有文档的 JSON 目标标识，按工具要求填写' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, result) => [{ type: 'text', text: result }],
    },
    execute(input, exec) {
      return requestLocalCad(JSON.stringify(input), exec.signal, exec.agent?.session?.id ?? '', 'parametric-modeling')
    },
  }))
}
