import { PassThrough } from 'node:stream'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { cadNativeTransport } from '../src/cad-native-transport.ts'
import { cadWindowsPipeScript } from '../src/cad-native-windows.ts'

const identity = { pid: 501, product: 'AutoCAD', version: '2026', pluginBuild: '1.0.0.0' }
const result = { ...identity, connectionId: 'private' }

it('does not require an Autodesk signature from acad.exe before launching', () => {
  const version = cadWindowsPipeScript.indexOf("$metadata.FileVersion -notmatch '^R25\\.1(?:\\.|$)'")
  const launch = cadWindowsPipeScript.indexOf('[CadPipePeer]::StartOwned')
  expect(version).toBeGreaterThan(-1)
  expect(cadWindowsPipeScript).not.toContain("Get-AuthenticodeSignature -LiteralPath $config.exe")
  expect(cadWindowsPipeScript).not.toContain("throw 'cad_executable_signature_rejected'")
  expect(cadWindowsPipeScript.slice(version, launch)).toContain("throw 'cad_editor_version_rejected'")
  expect(cadWindowsPipeScript).toContain("if ($reader.ReadUInt32() -ne 17744 -or $reader.ReadUInt16() -ne 34404) { throw 'cad_editor_architecture_rejected' }")
  expect(version).toBeLessThan(launch)
})

it('retains strict bridge signer and peer process checks', () => {
  expect(cadWindowsPipeScript).toContain("throw 'cad_publisher_signature_rejected'")
  expect(cadWindowsPipeScript).toContain("throw 'cad_plugin_signer_rejected'")
  expect(cadWindowsPipeScript).toContain("throw 'cad_pipe_peer_rejected'")
  expect(cadWindowsPipeScript).toContain("throw 'cad_pipe_acl_rejected'")
})

function fixture() {
  const input = new PassThrough()
  const output = new PassThrough()
  const dispose = vi.fn()
  const transport = cadNativeTransport(input, output, identity, 'single-use-token', dispose)
  async function nextFrame() {
    const [frame] = await once(output, 'data')
    return JSON.parse(String(frame)) as { id: string, operation: string, payload: object }
  }
  function reply(id: string, fields: object) {
    input.write(`${JSON.stringify({ id, result: fields })}\n`)
  }
  async function authenticate(fields = result) {
    const next = nextFrame()
    const hello = transport.pipe.hello('challenge', AbortSignal.timeout(2000))
    const request = await next
    expect(request).toMatchObject({ operation: 'hello', payload: { token: 'single-use-token', challenge: 'challenge' } })
    reply(request.id, { ...fields, challenge: 'challenge', protocolVersion: 1 })
    return hello
  }
  return { ...transport, dispose, nextFrame, reply, authenticate, input }
}

it('consumes the token and discards an aborted request’s late result without cancelling the next wait', async () => {
  const f = fixture()
  const signal = AbortSignal.timeout(2000)
  await expect(f.pipe.request('probe', {}, signal)).rejects.toThrow('cad_pipe_not_authenticated')
  await f.authenticate()
  await expect(f.pipe.hello('challenge', signal)).rejects.toThrow('cad_token_already_used')
  const abort = new AbortController()
  const firstFrame = f.nextFrame()
  const first = f.pipe.request('save', {}, abort.signal)
  const { id } = await firstFrame
  abort.abort(new Error('timeout'))
  await expect(first).rejects.toThrow('timeout')
  const secondFrame = f.nextFrame()
  const second = f.pipe.request('inspect', {}, signal)
  f.reply(id, { ...result, stale: true })
  f.reply((await secondFrame).id, { ...result, stopped: true })
  await expect(second).resolves.toMatchObject({ stopped: true })
  f.close()
})

it('closes on PID mismatch and notifies a late disconnect subscriber', async () => {
  const f = fixture()
  await expect(f.authenticate({ ...result, pid: 502 })).rejects.toThrow('cad_pipe_identity_invalid')
  const disconnected = vi.fn()
  f.pipe.onDisconnect(disconnected)
  expect(disconnected).toHaveBeenCalledOnce()
  expect(f.dispose).toHaveBeenCalledOnce()
})

it('rejects in-flight work when the native stream disconnects', async () => {
  const f = fixture()
  await f.authenticate()
  const next = f.nextFrame()
  const request = f.pipe.request('save', {}, AbortSignal.timeout(2000))
  await next
  f.input.end()
  await expect(request).rejects.toThrow('cad_pipe_disconnected')
})

it.skipIf(process.platform !== 'win32')('the Windows helper rejects an unsigned publisher before any pipe connection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cad-windows-trust-'))
  const plugin = join(root, 'CadBridge.dll')
  const publisherExecutable = join(root, 'Desktop.exe')
  const script = String.raw`
    $root = $env:CAD_TEST_ROOT
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
    Set-Acl -LiteralPath $root -AclObject $acl
  ` + cadWindowsPipeScript
  try {
    await writeFile(plugin, 'unsigned fixture')
    await writeFile(publisherExecutable, 'unsigned publisher fixture')
    const helper = spawn(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { env: { ...process.env, CAD_TEST_ROOT: root }, windowsHide: true, stdio: 'pipe' })
    try {
      let diagnostics = ''
      helper.stderr.setEncoding('utf8').on('data', (chunk: string) => { diagnostics += chunk })
      helper.stdout.resume()
      helper.stdin.end(`${JSON.stringify({ root, plugin, publisherExecutable, initializeRoot: false })}\n`)
      const [code] = await once(helper, 'close', { signal: AbortSignal.timeout(12_000) })
      expect(code).toBe(1)
      expect(diagnostics).toContain('cad_publisher_signature_rejected')
    } finally { helper.kill() }
  } finally { await rm(root, { force: true, recursive: true }) }
}, 15_000)
