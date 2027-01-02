import { execFile } from 'node:child_process'
import { dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'

const tools = [
  'cad_doctor', 'cad_compile_spec', 'cad_validate_spec', 'cad_learn_standard',
  'cad_generate_mechanical_2d', 'cad_generate_electrical_sld', 'cad_generate_pavement',
  'cad_inventory_dxf', 'cad_revise_dxf', 'cad_preview_and_diff', 'cad_generate_3d',
  'cad_project_3d_to_2d', 'cad_list_drivers', 'cad_verify_roundtrip', 'cad_compile_3d_spec',
  'cad_score_drawing', 'cad_revise_by_nl', 'cad_audit_legacy_drawing', 'cad_apply_revision_ir',
  'cad_vector_diff', 'cad_generate_feature_graph', 'cad_civil_bridge_calc', 'cad_generate_civil_bridge',
  'cad_get_drawing_process', 'cad_propagate_fixture_change', 'cad_run_acceptance', 'cad_grip_edit',
  'cad_generate_wwtp', 'cad_redline_closeout', 'cad_tolerance_and_dfm', 'cad_electrical_analysis',
  'cad_reconstruct_tianzheng', 'cad_generate_hvac', 'cad_audit_hvac',
] as const

const catalog = z.object({ tools: z.array(z.object({
  name: z.string(), description: z.string().optional(), inputSchema: z.record(z.string(), z.unknown()),
})) })
const response = z.object({ id: z.number().optional(), result: z.unknown(), error: z.object({ message: z.string() }).optional() })
const toolResult = z.object({ isError: z.boolean().optional(), content: z.array(z.object({
  type: z.string(), text: z.string().optional(),
})) })

/** The desktop owns the Python path, workspace and tool allowlist. */
export async function requestCadOperations(python: string, workspace: string,
  method: 'tools/list' | 'tools/call', params: object, signal: AbortSignal): Promise<unknown> {
  if (!isAbsolute(python) || !isAbsolute(workspace)) throw new Error('CAD Operations 运行时路径无效。')
  signal.throwIfAborted()
  const frames = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'HALV CAD', version: '1' },
    } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method, params },
  ]
  const input = frames.map(frame => JSON.stringify(frame)).join('\n') + '\n'
  const stdout = await new Promise<string>((resolve, reject) => {
    const { SystemRoot, WINDIR, TEMP, TMP, USERPROFILE, LOCALAPPDATA, APPDATA } = process.env
    const env = { SystemRoot, WINDIR, TEMP, TMP, USERPROFILE, LOCALAPPDATA, APPDATA,
      LIBREDWG_BIN_DIR: join(dirname(python), '..', '..', 'cad-operations-dwg'), CAD_DISABLE_USER_TOOLS: '1',
      MPLBACKEND: 'Agg', MPLCONFIGDIR: join(workspace, '.matplotlib') }
    const child = execFile(python, ['-I', '-B', '-X', 'utf8', '-m', 'cad_skill_core', 'mcp-stdio',
      '--workspace', workspace, ...tools.flatMap(name => ['--allow-tool', name])],
    { signal, cwd: workspace, env, timeout: 150_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    (error, output) => {
      if (error) reject(new Error('CAD Operations 内置运行时执行失败。', { cause: error }))
      else resolve(output)
    })
    child.stdin?.once('error', error => {
      if ((error as NodeJS.ErrnoException).code !== 'EPIPE') reject(error)
    })
    child.stdin?.end(input, 'utf8')
  })
  const messages = stdout.trim().split(/\r?\n/u).map(line => response.parse(JSON.parse(line)))
  const reply = messages.find(message => message.id === 2)
  if (reply?.error) throw new Error(reply.error.message)
  if (reply?.result === undefined) throw new Error('CAD Operations 未返回工具结果。')
  return reply.result
}

export async function listCadOperations(python: string, workspace: string, signal: AbortSignal) {
  const result = await requestCadOperations(python, workspace, 'tools/list', {}, signal)
  return catalog.parse(result).tools
}

export async function executeCadOperation(python: string, workspace: string, name: string,
  args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  if (!tools.some(tool => tool === name)) throw new Error('此 CAD Operations 工具未接入桌面版。')
  const result = toolResult.parse(await requestCadOperations(python, workspace, 'tools/call', { name, arguments: args }, signal))
  const texts = result.content.flatMap(item => item.type === 'text' && item.text !== undefined ? [item.text] : [])
  if (result.isError) throw new Error(texts.join('\n').slice(0, 2000) || 'CAD Operations 工具执行失败。')
  if (texts.length === 1) {
    try { return JSON.parse(texts[0]!) as unknown } catch { return texts[0] }
  }
  return texts
}
