import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { z } from 'zod'
import { restoreMissingWindowsShx } from './cad-shx-fonts.ts'
import { desktopCadVersion, maiyulaoCli, maiyulaoVersion } from './maiyulao-runtime.ts'
import { command, type CadRequest } from './maiyulao-commands.ts'

// Only the embedded Rust CAD VM receives model code. The Python entry point is fixed.
const adapter = `
import json, os, sys
import cadpeek
req = json.load(sys.stdin)
op = req['operation']
if op == 'cad_eval':
    source = 'const inputs = ' + json.dumps(req['inputs']) + ';\\n' + req['code']
    res = cadpeek.cad_eval(source, workspace=os.getcwd(), allow_external_xrefs=False)
elif op == 'dts':
    res = {'ok': True, 'result': cadpeek.dts()}
else:
    fn = {'inspect': cadpeek.inspect_cad, 'stats': cadpeek.stats_drawing}[op]
    res = fn(req['inputs'][0])
print(json.dumps(res, ensure_ascii=False, allow_nan=False))
`

const reply = z.looseObject({ ok: z.boolean(), message: z.string().optional(), hint: z.string().optional() })
type Reply = z.infer<typeof reply>

async function execute(cwd: string, request: CadRequest, inputs: string[], signal: AbortSignal): Promise<Reply> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|AUTHORIZATION/i.test(name)))
  env.HOME = process.env.HOME || homedir()
  const native = process.platform === 'win32' && process.arch === 'x64'
  const basic = 'optionsJson' in request && !Object.keys(request.optionsJson).length && ['inspect', 'stats'].includes(request.operation)
  const fallback = !native && (basic || request.operation === 'cad_eval' || request.operation === 'dts')
  const tool = fallback ? 'uv' : 'maiyulao-cad'
  const executable = native ? await maiyulaoCli(signal) : tool
  const args = fallback ? ['run', '--no-project', '--isolated', '--with', 'maiyulao-cad==' + maiyulaoVersion,
    'python', '-I', '-X', 'utf8', '-c', adapter] : command(request, inputs)
  let stdin = ''
  if (fallback) stdin = JSON.stringify({ ...request, inputs })
  else if (request.operation === 'cad_eval') stdin = 'const inputs = ' + JSON.stringify(inputs) + ';\n' + request.code
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, {
      cwd, env, signal, encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error && (signal.aborted || typeof error.code !== 'number' || !stdout.trim().startsWith('{'))) {
        let detail = stderr.trim().slice(0, 900) || `请检查本机 Maiyulao CAD ${desktopCadVersion()}。`
        if (error.code === 'ENOENT') detail = '请安装 ' + executable + ' 并重启桌面端。'
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') detail = '结果超过 4 MiB，请用 cad_eval 筛选后返回摘要。'
        if (signal.aborted) detail = '执行超时或已取消。'
        reject(new Error('CAD 内核运行失败。' + detail, { cause: error }))
        return
      }
      try {
        if (!fallback && request.operation === 'dts') {
          resolve({ ok: true, result: stdout })
          return
        }
        const raw: unknown = JSON.parse(stdout)
        const data = reply.parse(raw && typeof raw === 'object' && 'inspect' in raw ? raw.inspect : raw)
        if (error || !data.ok) {
          const reason = [data.message, data.hint].filter(Boolean).join(' ').slice(0, 1500)
          reject(new Error(reason || 'CAD 内核未返回有效结果。', { cause: error }))
          return
        }
        resolve(data)
      } catch (cause) {
        reject(new Error('CAD 内核返回格式无效。', { cause }))
      }
    })
    child.stdin?.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code !== 'EPIPE') reject(error)
    })
    child.stdin?.end(stdin)
  })
}

export async function runKernel(cwd: string, request: CadRequest, inputs: string[], signal: AbortSignal) {
  if (request.operation !== 'inspect' && request.operation !== 'stats') return execute(cwd, request, inputs, signal)
  const inspect = request.operation === 'inspect' ? request : { operation: 'inspect' as const, optionsJson: {} }
  const inspection = await execute(cwd, inspect, inputs, signal)
  const restored = await restoreMissingWindowsShx(process.env.HOME || homedir(), inspection.missing_shx_fonts)
  if (!restored && request.operation === 'inspect') return inspection
  return execute(cwd, request, inputs, signal)
}
