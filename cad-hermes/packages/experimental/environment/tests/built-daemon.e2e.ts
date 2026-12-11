import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { EnvironmentHandle } from '../src/handle.ts'
import EnvironmentRegistry from '../src/index.ts'

/** Keyless deployment smoke: copy the standalone daemon bundle outside the repository and serve over stdio. */

const daemon = fileURLToPath(new URL('../lib/daemon.js', import.meta.url))
const linuxNode = process.env.DSH_TEST_LINUX_NODE

describe.skipIf(!existsSync(daemon))('built daemon bundle (plain node, outside the repository)', () => {
  it('runs a standalone stdio execution process and terminates it on disposal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-rx-'))
    const ctx = new Context()
    const stopped: Promise<Error>[] = []
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(directory, { recursive: true, force: true })
    })
    const copy = join(directory, 'daemon.mjs')
    await copyFile(daemon, copy)
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(LocalSandbox, {})
    await ctx.plugin(SandboxPolicyService, { mode: 'danger-full-access' })
    await ctx.plugin(EnvironmentRegistry, {
      maxFrameBytes: 65536, maxMessageBytes: 1024 * 1024, maxPending: 4, cancelGraceMs: 10_000, killGraceMs: 2000, connectTimeoutMs: 10_000,
    })
    const built = EnvironmentHandle('built')
    const node = linuxNode === undefined ? process.execPath : '/runtime/node'
    ctx.environments.register({ handle: built, displayName: 'Built daemon' }, {
      async open() {
        // The daemon exposes the supplied ripgrep path without invoking it.
        const flags = ['serve', '--stdio', '--ripgrep', node]
        const argv = linuxNode === undefined ? [node, copy, ...flags] : [
          'docker', 'run', '--rm', '-i', '--pull=never', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
          '--security-opt', 'no-new-privileges', '--user', '65534:65534', '--tmpfs', '/workspace:rw,nosuid,nodev,mode=1777',
          '--mount', `type=bind,source=${linuxNode},target=${node},readonly`,
          '--mount', `type=bind,source=${copy},target=/daemon.mjs,readonly`, '--workdir', '/workspace',
          'python:3.11-slim', node, '/daemon.mjs', ...flags,
        ]
        const handle = ctx.subprocess.spawn({
          argv, cwd: directory, graceMs: 2000,
          stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 4096 } },
        })
        const ended = handle.done.then(outcome => new Error(`daemon exited with ${outcome.exitCode}: ${handle.collected.stderr?.readFrom(0).text ?? ''}`))
        stopped.push(ended)
        return { input: handle.stdout!, output: handle.stdin!, security: { kind: 'authenticated-transport' }, ended, close: () => { handle.terminate() } }
      },
    })
    const print = ctx.environments.define(async (node: string, env) => (await env.exec([node, '-e', 'process.stdout.write("built")'])).stdout,
      { result: z.string() })
    const value = await print(built, node, { signal: new AbortController().signal })
    expect(value).toBe('built')
    const ripgrep = ctx.environments.define((_args: null, env) => env.ripgrep, { result: z.string() })
    await expect(ripgrep(built, null, { signal: new AbortController().signal })).resolves.toBe(node)
    // The bundled worker supplies base utilities, and a reused definition runs from the connection's definition cache.
    const encode = ctx.environments.define((text: string) => Buffer.from(new TextEncoder().encode(text)).toString('base64'),
      { result: z.string() })
    await expect(encode(built, 'built', { signal: new AbortController().signal })).resolves.toBe(Buffer.from('built').toString('base64'))
    await expect(print(built, node, { signal: new AbortController().signal })).resolves.toBe('built')
    // Binary values over the frame limit travel as several frames in both directions.
    const reverse = ctx.environments.define((bytes: Uint8Array) => bytes.toReversed(), { result: z.instanceof(Uint8Array) })
    const bytes = new Uint8Array(200_000).map((_, index) => index % 251)
    await expect(reverse(built, bytes, { signal: new AbortController().signal })).resolves.toEqual(bytes.toReversed())
    if (linuxNode !== undefined) {
      const workspace = ctx.environments.define(async (executable: string, env) => (await env.exec([
        executable, '-e', `const fs = require('node:fs');
        fs.writeFileSync('/workspace/result.bin', Buffer.from([0, 13, 10, 255]));
        const bytes = fs.readFileSync('/workspace/result.bin');
        process.stdout.write(JSON.stringify({ uid: process.getuid(), bytes: [...bytes] }));`,
      ])).stdout, { result: z.string() })
      await expect(workspace(built, node, { signal: new AbortController().signal }))
        .resolves.toBe('{"uid":65534,"bytes":[0,13,10,255]}')
    }
    await ctx.fiber.dispose()
    expect(stopped).toHaveLength(1)
    await stopped[0]
  })
})
