import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { extname, win32 } from 'node:path'
import { logCadRequest } from './cad-request-log.ts'
import { cadRunningInstanceScript } from './cad-running-instance.ts'

const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
${cadRunningInstanceScript}
try {
  $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PATH__')) | ConvertFrom-Json
  $deadline = [DateTime]::UtcNow.AddSeconds(90)
  $attachDeadline = [DateTime]::UtcNow.AddSeconds(8)
  $startupAttempted = $false
  $cad = $null
  while ($null -eq $cad) {
    try { $cad = GetRunningAutoCad; break }
    catch {
      if ($_.Exception.GetBaseException().HResult -notin @(-2147221021, -2147221005, -2147418111, -2147417846)) { throw }
      if (!$startupAttempted -and !(TestAutoCadProcess)) {
        $startupAttempted = $true
        $cad = StartAutoCad
        if ($null -ne $cad) { break }
      }
      if ([DateTime]::UtcNow -gt $attachDeadline) { throw '无法连接当前 Windows 会话中的 AutoCAD。请确认已打开 AutoCAD 主窗口并处理其中的提示。' }
      Start-Sleep -Milliseconds 500
    }
  }
  while ($true) {
    try { if ($cad.GetAcadState().IsQuiescent) { break } }
    catch {
      if ($_.Exception.GetBaseException().HResult -notin @(-2147418111, -2147417846)) { throw }
    }
    if ([DateTime]::UtcNow -gt $deadline) { throw 'AutoCAD is busy. Finish the current command and retry.' }
    Start-Sleep -Milliseconds 500
  }
  $cad.Visible = $true
  $document = $cad.Documents.Open($path)
  $document.Activate()
  $document.Regen(1)
  $cad.ZoomExtents()
  @{ document = $document.FullName; entityCount = $document.ModelSpace.Count; visible = $cad.Visible; activeDocument = $cad.ActiveDocument.FullName } | ConvertTo-Json -Compress
} catch {
  if ($_.Exception.GetBaseException().HResult -in @(-2147418111, -2147417846)) {
    @{ error = '现有 AutoCAD 正忙或有待处理的提示，暂时无法打开图纸。请检查当前 CAD 窗口。' } | ConvertTo-Json -Compress
    exit 1
  }
  @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
  exit 1
}
`

/** Opens only a completed CAD download and verifies the active AutoCAD document. */
export async function openDownloadedCad(path: string): Promise<number> {
  if (!['.dxf', '.dwg'].includes(extname(path).toLowerCase())) throw new Error('Only DXF and DWG drawings are supported')
  const root = process.env.SystemRoot ?? process.env.WINDIR
  if (process.platform !== 'win32' || !root || !win32.isAbsolute(root)) throw new Error('Opening a CAD drawing requires Windows')
  const requestId = randomUUID()
  const started = performance.now()
  logCadRequest('cad_file_open_started', { requestId, path })
  try {
    const encodedPath = Buffer.from(JSON.stringify(path), 'utf8').toString('base64')
    const command = script.replace('__PATH__', encodedPath)
    const output = await runPowerShell(root, command, path)
    const result = JSON.parse(output) as {
      error?: string
      document?: string
      activeDocument?: string
      entityCount?: number
      visible?: boolean
    }
    if (result.error) throw new Error(`AutoCAD failed to open the drawing: ${result.error}. File saved at ${path}`)
    if (result.visible !== true || typeof result.entityCount !== 'number' || typeof result.document !== 'string'
      || typeof result.activeDocument !== 'string'
      || win32.normalize(result.document).toLowerCase() !== win32.normalize(path).toLowerCase()
      || win32.normalize(result.activeDocument).toLowerCase() !== win32.normalize(path).toLowerCase()) {
      throw new Error(`AutoCAD did not confirm the drawing as its active document. File saved at ${path}`)
    }
    logCadRequest('cad_file_open_completed', {
      requestId, path, entityCount: result.entityCount, durationMs: Math.round(performance.now() - started),
    })
    return result.entityCount
  } catch (error) {
    logCadRequest('cad_file_open_failed', { requestId, path, errorType: String(error) })
    throw error
  }
}

function runPowerShell(root: string, command: string, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(win32.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64'),
    ], { windowsHide: true, stdio: 'pipe' })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => finish(new Error(`AutoCAD open timed out. Drawing saved at ${path}`)), 120_000)
    const finish = (error?: Error, value?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) {
        child.kill()
        reject(error)
      } else resolve(value ?? '')
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > 64 * 1024) finish(new Error('AutoCAD returned too much output'))
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
      if (stderr.length > 8 * 1024) stderr = stderr.slice(-8 * 1024)
    })
    child.once('error', error => finish(new Error(`Could not start AutoCAD control script: ${error.message}`)))
    child.once('close', code => {
      if (settled) return
      if (code !== 0) {
        const structuredError = stdout.match(/\{[^\r\n]*"error"[^\r\n]*\}/)?.[0]
        if (structuredError !== undefined) {
          try {
            const result = JSON.parse(structuredError) as { error?: string }
            if (typeof result.error === 'string') {
              finish(new Error(`AutoCAD failed to open the drawing: ${result.error}. File saved at ${path}`))
              return
            }
          } catch { /* Fall back to process diagnostics when PowerShell output is malformed. */ }
        }
        finish(new Error(`AutoCAD control script exited with code ${code}: ${stderr.trim() || stdout.trim() || 'no details'}. Drawing saved at ${path}`))
        return
      }
      finish(undefined, stdout)
    })
  })
}
