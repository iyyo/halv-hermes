import { Context } from '@deepseek-ai/cordis'
import EnvironmentRegistry from '@deepseek-ai/dsh-environment'
import { serveConnection } from '@deepseek-ai/dsh-environment/src/daemon.ts'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { EnvironmentFiles } from '@deepseek-ai/dsh-fs-env'
import { expect, it, vi } from 'vitest'
import { registerAttachmentImport } from '../src/import-attachment.ts'

it('copies only a matching conversation attachment and writes through the selected workspace policy', async () => {
  const ctx = new Context()
  const ref = { name: 'drawing.dxf', attachmentId: `sha256:${'01234567'.repeat(8)}`, bytes: 3 }
  const readFileStream = vi.fn(async function* () { yield Uint8Array.of(1, 2, 3) })
  const register = vi.fn((_tool: ToolDefinition) => () => {})
  const run = vi.fn(async (_handle: string, request: { op: string; path: string; cwd?: string }) => {
    if (request.op === 'resolve') {
      const path = `${request.cwd}/${request.path}`
      return { real: path, display: path }
    }
    return { operation: 'create', version: 'v1', before: null }
  })
  ctx.provide('attachments', { readFileStream } as never)
  ctx.provide('environments', { limits: { maxMessageBytes: 65536 }, define: () => run, handle: (id: string) => id } as never)
  ctx.provide('tools', { register } as never)
  const fiber = await ctx.plugin(registerAttachmentImport)
  try {
    const tool = register.mock.calls[0]![0]
    const exec = {
      agent: {
        session: { snapshotEvents: () => [{ type: 'user/message', data: { content: [{ type: 'file', attachment: ref }] } }] },
        ctx: { get: () => ({ resolve: () => ({ mode: 'workspace-write', workspaceRoot: '/host' }) }) },
      },
      environment: { id: 'isolated', cwd: '/workspace' }, signal: new AbortController().signal,
    } as never
    await expect(tool.execute({ name: 'other.dxf', digest: '01234567' }, exec)).rejects.toThrow()
    expect(readFileStream).not.toHaveBeenCalled()
    const path = await tool.execute({ name: ref.name, digest: '01234567' }, exec)
    expect(path).toMatch(/^\/workspace\/attachment-[a-f0-9-]+\.dxf$/u)
    expect(run).toHaveBeenLastCalledWith('isolated', expect.objectContaining({ op: 'write', path, content: Buffer.from([1, 2, 3]) }),
      expect.objectContaining({ sandbox: { mode: 'workspace-write', workspaceRoot: '/workspace' } }))
  } finally {
    await fiber.dispose()
  }
})

it('imports binary bytes over the environment daemon protocol', async () => {
  const linuxNode = process.env.DSH_TEST_LINUX_NODE
  let containerExit: Promise<Error> | undefined
  const ctx = new Context()
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'halv-attachment-daemon-')))
  const bytes = Buffer.from([0, 13, 10, 255])
  const ref = { name: 'drawing.dxf', attachmentId: `sha256:${'01234567'.repeat(8)}`, bytes: bytes.length }
  const register = vi.fn((_tool: ToolDefinition) => () => {})
  try {
    await ctx.plugin(EnvironmentRegistry, {
      maxFrameBytes: 16384, maxMessageBytes: 65536, maxPending: 8,
      cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: linuxNode ? 30_000 : 10_000,
    })
    const handle = ctx.environments.handle('attachment-fixture')
    ctx.environments.register({ handle, displayName: 'Attachment fixture' }, {
      async open() {
        if (linuxNode) {
          const daemon = fileURLToPath(new URL('../../../packages/experimental/environment/lib/daemon.js', import.meta.url))
          const child = spawn('docker', [
            'run', '--rm', '-i', '--pull=never', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
            '--security-opt', 'no-new-privileges', '--user', '65534:65534', '--tmpfs', '/workspace:rw,nosuid,nodev,mode=1777',
            '--mount', `type=bind,source=${linuxNode},target=/runtime/node,readonly`,
            '--mount', `type=bind,source=${daemon},target=/daemon.mjs,readonly`, '--workdir', '/workspace',
            'python:3.11-slim', '/runtime/node', '/daemon.mjs', 'serve', '--stdio', '--ripgrep', '/runtime/node',
          ], { stdio: ['pipe', 'pipe', 'inherit'] })
          const ended = new Promise<Error>(resolve => {
            child.once('error', resolve)
            child.once('close', code => resolve(new Error(`Attachment daemon exited with ${code}`)))
          })
          containerExit = ended
          return { input: child.stdout, output: child.stdin, security: { kind: 'authenticated-transport' }, ended, close: () => { child.stdin.end() } }
        }
        const toDaemon = new PassThrough()
        const toHost = new PassThrough()
        const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
        return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
      },
    })
    ctx.provide('attachments', { async *readFileStream() { yield bytes } } as never)
    ctx.provide('tools', { register } as never)
    await ctx.plugin(registerAttachmentImport)
    const exec = {
      agent: {
        session: { snapshotEvents: () => [{ type: 'user/message', data: { content: [{ type: 'file', attachment: ref }] } }] },
        ctx: { get: () => ({ resolve: () => ({ mode: 'workspace-write', workspaceRoot: cwd }) }) },
      },
      environment: { id: handle, cwd: linuxNode ? '/workspace' : cwd }, signal: new AbortController().signal,
    } as never
    const path = await register.mock.calls[0]![0].execute({ name: ref.name, digest: '01234567' }, exec)
    if (typeof path !== 'string') throw new Error('Expected the imported attachment path')
    if (linuxNode) {
      const fs = new EnvironmentFiles(ctx.environments).files(handle)
      const target = await fs.resolve(path)
      expect(Buffer.from(await fs.readBytes(target, new AbortController().signal, bytes.length))).toEqual(bytes)
    } else {
      expect(await readFile(path)).toEqual(bytes)
    }
  } finally {
    await ctx.fiber.dispose()
    await containerExit
    await rm(cwd, { recursive: true, force: true })
  }
}, process.env.DSH_TEST_LINUX_NODE ? 60_000 : undefined)
