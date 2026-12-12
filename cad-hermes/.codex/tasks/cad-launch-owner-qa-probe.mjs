import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { cadWindowsPipeScript } from '../../apps/desktop/src/cad-native-windows.ts'

const root = await mkdtemp(join(tmpdir(), 'cad-owner-independent-'))
const launch = cadWindowsPipeScript.slice(cadWindowsPipeScript.indexOf('  $launch = Read-Config'), cadWindowsPipeScript.indexOf('  $rights ='))
  .replace('$start.Arguments = \'/nologo /b "\' + $launch.scriptPath + \'"\'', '$start.Arguments = \'-e "setInterval(() => {}, 1000)"\'')
const finalizer = cadWindowsPipeScript.slice(cadWindowsPipeScript.indexOf('  if ($editor)'))
const originalDefinitions = cadWindowsPipeScript.slice(0, cadWindowsPipeScript.indexOf('$inputStream ='))
async function absent(pid) {
  for (let i = 0; i < 100; i++) {
    try { process.kill(pid, 0) } catch { return }
    await delay(50)
  }
  throw new Error(`still_alive_${pid}`)
}
try {
  for (const mode of ['host-kill', 'host-kill', 'eof', 'helper-kill', 'job-fail']) {
    let definitions = originalDefinitions
    if (mode === 'job-fail') {
      definitions = definitions.replace('var handle = editor.Handle;', 'var handle = editor.Handle; Console.WriteLine("{\\"spawned\\":" + editor.Id + "}");')
        .replace('!AssignProcessToJobObject(ownerJob, handle)', '!AssignProcessToJobObject(IntPtr.Zero, handle)')
    }
    const script = `${definitions}
$config=ConvertFrom-Json ([Console]::ReadLine())
function Read-Config { $line=[Console]::ReadLine(); if ($null -eq $line) { throw 'host_eof' }; ConvertFrom-Json $line }
function Send-Status($value) { [Console]::WriteLine((ConvertTo-Json -Compress $value)) }
try { ${launch} } catch { [Console]::Error.WriteLine($_.Exception.Message) } finally { ${finalizer}`
    const host = spawn(process.execPath, ['--input-type=module', '-e', `
      import {spawn} from 'node:child_process';
      const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',process.argv[1]],{windowsHide:true});
      console.log(JSON.stringify({helperPid:child.pid}));
      process.stdin.pipe(child.stdin); child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
      child.stdin.on('error',()=>{});
    `, Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true })
    let errors = ''
    host.stderr.on('data', data => { errors += data })
    host.stdin.on('error', () => {})
    const lines = createInterface({ input: host.stdout })
    const iterator = lines[Symbol.asyncIterator]()
    const next = async () => {
      const value = await iterator.next()
      if (value.done) throw new Error(`unexpected_exit ${errors}`)
      return JSON.parse(value.value)
    }
    let editorPid
    let helperPid
    try {
      helperPid = (await next()).helperPid
      host.stdin.write(JSON.stringify({ exe: process.execPath, root, pipe: 'qa-independent-pipe', hostPid: host.pid }) + '\n')
      host.stdin.write(JSON.stringify({ scriptPath: join(root, 'unused.scr'), token: 'qa-isolated-token' }) + '\n')
      const status = await next()
      editorPid = status.pid ?? status.spawned
      if (!Number.isSafeInteger(editorPid)) throw new Error('missing_editor_pid')
      if (mode === 'host-kill') host.kill()
      if (mode === 'eof') host.stdin.end()
      if (mode === 'helper-kill') process.kill(helperPid)
      await absent(editorPid)
      await absent(helperPid)
      if (mode === 'job-fail' && !errors.includes('cad_editor_ownership_failed')) throw new Error(`wrong_failure ${errors}`)
      console.log(JSON.stringify({ mode, editorPid, helperPid, clean: true, diagnostic: errors.trim() }))
    } finally {
      host.stdin.end()
      if (host.exitCode === null && host.signalCode === null) {
        const exited = once(host, 'exit')
        host.kill()
        await exited
      }
      lines.close()
      if (editorPid) await absent(editorPid)
      if (helperPid) await absent(helperPid)
    }
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
