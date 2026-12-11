/** Registers the CAD drafting operation for the selected workspace. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool, EnvironmentUnavailableError, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { EnvironmentFiles } from '@deepseek-ai/dsh-fs-env'
import { remoteSandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import type { EnvironmentContext, EnvironmentRegistry } from '@deepseek-ai/dsh-environment'
import type {} from '@deepseek-ai/dsh-api-workspace-files'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'

// Managed reviews use a job-bound host call, outside the independent workspace DXF tool.
export { flangeReviewToolId, reviewManagedFlange } from './cad-managed-tool.ts'

async function draftInWorkspace(request: { cwd: string; filename: string; kind: string; input: string }, env: EnvironmentContext): Promise<string> {
  const result = await env.exec(['/bin/sh', '-c',
    'umask 077; set -C; exec 3> "$2" || exit 1; python3 /opt/halv/run_draft.py "$1" >&3 || { rm -f -- "$2"; exit 1; }',
    'halv-cad-draft', request.kind, request.filename], { cwd: request.cwd, input: request.input })
  return result.exitCode === 0 ? '' : result.stderr || 'CAD drafting failed in the isolated workspace.'
}

/** @param ctx - Booted Desktop Host. @param token - Credential for the optional legacy drafting service. */
export function registerCadDraftTool(ctx: Context, token?: string): void {
  let remote: { registry: EnvironmentRegistry; files: EnvironmentFiles } | undefined
  ctx.inject(['environments'], (scope) => {
    const registry = scope.environments
    scope.effect(() => {
      remote = { registry, files: new EnvironmentFiles(registry) }
      return () => { remote = undefined }
    }, 'CAD drafting environment files')
  })
  ctx.tools.register(defineTool({
    name: 'halv_cad_draft',
    description: 'Generate an editable 2D DXF and audit report from confirmed dimensions. Returns a ZIP in the session workspace.',
    environment: 'bound',
    parameters: {
      kind: { type: 'string', required: true, enum: ['recipe', 'manifest'], description: 'Use recipe for shafts and flanges, or manifest for drawing primitives.' },
      input: { type: 'string', required: true, description: 'OmniCAD input JSON text with confirmed dimensions in millimetres.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, path) => [{ type: 'text', text: `Created ${path} containing drawing.dxf and audit.json.` }],
    },
    async execute({ kind, input }, exec) {
      const session = exec.agent?.session
      if (!session) throw new ToolContextUnavailableError('CAD drafting requires a session workspace.')
      const { signal, environment } = exec
      const policy = exec.agent?.ctx.get('sandboxPolicy')?.resolve({ session })
      if (!policy || policy.mode === 'read-only') throw new ToolContextUnavailableError('CAD drafting requires a writable session workspace.')
      if (Buffer.byteLength(input) > 2 * 1024 * 1024) throw new ToolArgsError(['CAD input exceeds 2 MiB.'])
      const filename = `halv-cad-${randomUUID()}.zip`
      let save: (bytes: Uint8Array) => Promise<unknown>
      if (environment === undefined) {
        const scope = await ctx.workspaceFiles.scopeOf(session.id, signal)
        if (!scope) throw new ToolContextUnavailableError('CAD drafting requires a writable session workspace.')
        const target = await ctx.fs.resolve(filename, { cwd: scope.workspaceRoot, signal })
        save = bytes => ctx.fs.writeBytes(target, bytes, { kind: 'createIfAbsent' }, signal, policy)
      } else {
        if (remote === undefined) throw new EnvironmentUnavailableError(environment.id)
        const { registry, files } = remote
        const handle = registry.handle(environment.id)
        const cwd = environment.cwd ?? (await registry.capabilities(handle, { signal })).cwd
        const environmentPolicy = await remoteSandboxPolicy(policy, cwd, async () => cwd)
        const fs = files.files(handle)
        const target = await fs.resolve(filename, { cwd, signal })
        const draft = registry.define(draftInWorkspace, { result: z.string() })
        const failure = await draft(handle, { cwd, filename, kind, input }, {
          signal, ...(environmentPolicy === undefined ? {} : { sandbox: environmentPolicy }),
        })
        if (failure) throw new ToolContextUnavailableError(failure)
        return target.displayPath
      }
      if (!token) throw new ToolContextUnavailableError('CAD drafting requires the isolated workspace.')
      const response = await fetch(`http://127.0.0.1:19611/${kind}`, {
        method: 'POST', redirect: 'error', body: input,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(105_000)]),
      })
      if (!response.ok || response.headers.get('content-type') !== 'application/zip') {
        await response.body?.cancel()
        throw new ToolContextUnavailableError(`CAD drafting service returned HTTP ${response.status}.`)
      }
      const chunks: Uint8Array[] = []
      let length = 0
      if (!response.body) throw new ToolContextUnavailableError('CAD drafting service returned an empty response.')
      for await (const chunk of response.body) {
        length += chunk.byteLength
        if (length > 16 * 1024 * 1024) throw new ToolContextUnavailableError('CAD archive exceeds 16 MiB.')
        chunks.push(chunk)
      }
      if (length === 0) throw new ToolContextUnavailableError('CAD drafting service returned an empty archive.')
      await save(Buffer.concat(chunks, length))
      return filename
    },
  }))
}
