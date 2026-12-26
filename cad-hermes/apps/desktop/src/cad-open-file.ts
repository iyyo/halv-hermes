import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { logCadRequest } from './cad-request-log.ts'
import { cadRunningInstanceScript } from './cad-running-instance.ts'

const findAutoCad2019 = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
${cadRunningInstanceScript}
$cad = $null
try { $cad = GetRunningAutoCad }
catch {
  if ($_.Exception.GetBaseException().HResult -notin @(-2147221021, -2147221005, -2147221164)) { throw }
}
if ($null -ne $cad) {
  $path = $env:HALV_CAD_OPEN_FILE
  foreach ($document in $cad.Documents) {
    if ($document.FullName -ieq $path) {
      $document.Activate()
      Write-Output 'attached'
      exit 0
    }
  }
  $null = $cad.Documents.Open($path)
  Write-Output 'attached'
  exit 0
}
$base = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
$release = $base.OpenSubKey('SOFTWARE\Autodesk\AutoCAD\R23.0')
if ($null -eq $release) { exit 0 }
foreach ($name in $release.GetSubKeyNames()) {
  $product = $release.OpenSubKey($name)
  $location = $product.GetValue('AcadLocation')
  if (!$location) { $location = $product.GetValue('InstallLocation') }
  if ($location -isnot [string] -or $location -notmatch '^[A-Za-z]:[\\/]') { continue }
  $exe = [IO.Path]::Combine($location, 'acad.exe')
  if (![IO.File]::Exists($exe)) { continue }
  $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
  if ($version.FileVersion -match '^R?23\.0(?:\.|$)') {
    Write-Output $exe
    break
  }
}
`

/** Open in the running AutoCAD 2019 instance, or launch the installed editor when absent. */
export async function openDownloadedCad(path: string): Promise<void> {
  if (!win32.isAbsolute(path) || !['.dxf', '.dwg'].includes(win32.extname(path).toLowerCase())) {
    throw new Error('Only absolute DXF and DWG paths are supported')
  }
  const systemRoot = process.env.SystemRoot
  if (process.platform !== 'win32' || !systemRoot || !win32.isAbsolute(systemRoot)) {
    throw new Error('Opening a CAD drawing requires Windows')
  }
  const requestId = randomUUID()
  const started = performance.now()
  logCadRequest('cad_file_open_started', { requestId, path })
  try {
    const { stdout } = await promisify(execFile)(win32.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(findAutoCad2019, 'utf16le').toString('base64')],
      { timeout: 30_000, windowsHide: true, encoding: 'utf8', env: { ...process.env, HALV_CAD_OPEN_FILE: path } })
    const executable = stdout.trim()
    if (executable === 'attached') {
      logCadRequest('cad_file_open_attached', { requestId, path, durationMs: Math.round(performance.now() - started) })
      return
    }
    if (!win32.isAbsolute(executable)) throw new Error('未找到已安装的 AutoCAD 2019')
    const child = spawn(executable, [path], { cwd: win32.dirname(executable), detached: true, stdio: 'ignore' })
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
    child.unref()
    logCadRequest('cad_file_open_dispatched', { requestId, path, durationMs: Math.round(performance.now() - started) })
  } catch (error) {
    logCadRequest('cad_file_open_failed', { requestId, path, errorType: String(error) })
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`无法启动 AutoCAD 2019：${message}。文件已保存至 ${path}`, { cause: error })
  }
}
