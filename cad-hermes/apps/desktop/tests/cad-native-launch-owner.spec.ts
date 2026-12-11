import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { cadWindowsPipeScript } from '../src/cad-native-windows.ts'

it.skipIf(process.platform !== 'win32')('the launch owner cleans its child on host hard exit before connect, repeatedly in the same root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cad-launch-owner-'))
  // Execute the production launch and finalizer with a harmless Windows process.
  const launch = cadWindowsPipeScript.slice(cadWindowsPipeScript.indexOf('  $launch = Read-Config'), cadWindowsPipeScript.indexOf('  $rights ='))
    .replace("$start.Arguments = '/nologo /b \"' + $launch.scriptPath + '\"'", "$start.Arguments = '-e \"setInterval(() => {}, 1000)\"'")
  const finalizer = cadWindowsPipeScript.slice(cadWindowsPipeScript.indexOf('  if ($editor)'))
  const definitions = cadWindowsPipeScript.slice(0, cadWindowsPipeScript.indexOf('$inputStream ='))
  const script = `${definitions}
$config=ConvertFrom-Json ([Console]::ReadLine())
function Read-Config { $line=[Console]::ReadLine(); if ($null -eq $line) { throw 'host_eof' }; ConvertFrom-Json $line }
function Send-Status($value) { [Console]::WriteLine((ConvertTo-Json -Compress $value)) }
try { ${launch} } catch { [Console]::Error.WriteLine($_.Exception.Message) } finally { ${finalizer}`
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const host = spawn(process.execPath, ['--input-type=module', '-e', `
        import { spawn } from 'node:child_process';
        const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', process.argv[1]], { windowsHide: true });
        process.stdout.write(JSON.stringify({ helperPid: helper.pid }) + '\\n');
        process.stdin.pipe(helper.stdin);
        helper.stdout.pipe(process.stdout);
        helper.stderr.pipe(process.stderr);
      `, Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true })
      let errors = ''
      host.stderr.on('data', data => { errors += String(data) })
      const lines = createInterface({ input: host.stdout })
      const received = lines[Symbol.asyncIterator]()
      try {
        const owner = await received.next()
        const helperPid = (JSON.parse(String(owner.value)) as { helperPid: number }).helperPid
        host.stdin.write(`${JSON.stringify({ exe: process.execPath, root, pipe: 'isolated-test-pipe', hostPid: host.pid })}\n`)
        host.stdin.write(`${JSON.stringify({ scriptPath: join(root, 'empty.scr'), token: 'test-only-token' })}\n`)
        const output = await received.next()
        if (output.done) throw new Error(`helper_failed ${errors}`)
        const pid = (JSON.parse(output.value) as { pid: number }).pid
        expect(pid).toBeGreaterThan(0)
        const exited = once(host, 'exit')
        host.kill()
        await exited
        // The helper owns the editor before publishing its PID to the host.
        // Killing that host never sends the third, connect frame.
        await waitForExit(pid)
        await waitForExit(helperPid)
      } finally {
        host.stdin.end()
        if (host.exitCode === null && host.signalCode === null) host.kill()
        lines.close()
      }
    }
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) }
}, 20000)

async function waitForExit(pid: number) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { process.kill(pid, 0) } catch { return }
    await setTimeout(50)
  }
  throw new Error(`owned_process_still_running_${pid}`)
}
