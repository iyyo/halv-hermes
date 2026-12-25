import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)
// The upstream OCCT worker has a 180-second deadline of its own.
const executionTimeoutMs = 210_000
const requestSchema = z.object({
  operation: z.enum(['search', 'describe', 'execute']),
  target: z.string().trim().min(1).max(200),
  argumentsJson: z.string().optional(),
  documentTargetJson: z.string().optional(),
})
const bridge = String.raw`
import asyncio, json, os, sys
from datetime import timedelta
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

async def main():
    name, args = json.loads(sys.argv[1])
    params = StdioServerParameters(
        command=sys.executable, args=["-I", "mcp-server/server.py", "--transport", "stdio"],
        env={"SW_MCP_DISCOVERY": "search", "SW_MCP_APPROVAL": "task",
             "PYTHONIOENCODING": "utf-8", "SW_MCP_OUTPUT_ROOT": sys.argv[2]},
        cwd=os.getcwd(),
    )
    async with stdio_client(params) as (reader, writer):
        async with ClientSession(reader, writer, read_timeout_seconds=timedelta(seconds=195 if name == 'sw_call_tool' else 150)) as session:
            await session.initialize()
            result = await session.call_tool(name, args)
            print(result.model_dump_json(by_alias=True, exclude_none=True))

asyncio.run(main())
`

function jsonObject(value: string | undefined) {
  if (value === undefined) return undefined
  return z.record(z.string(), z.unknown()).parse(JSON.parse(value))
}

export async function runParametricModeling(input: unknown, runtime: string, outputRoot: string,
  approve: (tool: string, argumentsText: string) => Promise<boolean>): Promise<string> {
  if (process.platform !== 'win32') throw new Error('三维建模需要 Windows 和已授权的 SolidWorks。')
  if (typeof input !== 'string' || Buffer.byteLength(input) > 20_000) throw new Error('三维建模参数无效。')
  const request = requestSchema.parse(JSON.parse(input))
  if (request.operation !== 'search' && !/^[a-z][a-z0-9_]{0,127}$/.test(request.target)) {
    throw new Error('三维建模工具名无效。')
  }
  const python = join(runtime, '.venv', 'Scripts', 'python.exe')
  if (!isAbsolute(runtime)) throw new Error('三维建模运行目录必须是绝对路径。')
  await Promise.all([access(python), access(join(runtime, 'mcp-server', 'server.py'))]).catch(() => {
    throw new Error('三维建模执行器尚未配置，请安装运行时。')
  })
  const name = { search: 'sw_search_tools', describe: 'sw_describe_tool', execute: 'sw_call_tool' }[request.operation]
  const args = request.operation === 'search' ? { query: request.target } : { name: request.target }
  if (request.operation === 'execute') {
    const parameters = jsonObject(request.argumentsJson) ?? {}
    const document = jsonObject(request.documentTargetJson)
    Object.assign(args, { arguments: parameters, document_target: document })
    if (!await approve(request.target, JSON.stringify({ parameters, document }, null, 2))) {
      return '已取消三维建模操作。'
    }
  }
  let stdout: string
  try {
    ({ stdout } = await run(python, ['-X', 'utf8', '-I', '-c', bridge, JSON.stringify([name, args]), outputRoot],
      { cwd: runtime, timeout: request.operation === 'execute' ? executionTimeoutMs : 180_000,
        maxBuffer: 4 * 1024 * 1024, windowsHide: true }))
  } catch (error) {
    throw new Error('三维建模执行器未返回结果。请检查运行环境和 SolidWorks 当前文档后再重试。', { cause: error })
  }
  const result = z.object({ isError: z.boolean().optional(), content: z.array(z.unknown()),
    structuredContent: z.unknown().optional() }).parse(JSON.parse(stdout))
  if (result.isError) throw new Error(JSON.stringify(result.content))
  return JSON.stringify(result)
}
