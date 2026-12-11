/** Discover installed AutoCAD editors using read-only Windows APIs. */
import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import type { CadCandidate, CadNativeStatus } from './cad-native-status.ts'
export type { CadCandidate, CadNativeStatus } from './cad-native-status.ts'

const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$rows = @(foreach ($view in 'Registry64', 'Registry32') {
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', $view)
  $autocad = $base.OpenSubKey('SOFTWARE\Autodesk\AutoCAD')
  if ($null -eq $autocad) { continue }
  foreach ($release in $autocad.GetSubKeyNames()) {
    $releaseKey = $autocad.OpenSubKey($release)
    foreach ($product in $releaseKey.GetSubKeyNames()) {
      $entry = $releaseKey.OpenSubKey($product)
      $location = $entry.GetValue('AcadLocation')
      if (-not $location) { $location = $entry.GetValue('InstallLocation') }
      if ($location -isnot [string] -or $location -notmatch '^[A-Za-z]:[\\/]') { continue }
      $exe = [IO.Path]::Combine($location, 'acad.exe')
      $status = 'MissingExecutable'; $publisher = $false; $version = $release; $bits = $null
      if ([IO.File]::Exists($exe)) {
        try {
          $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
          if ($info.FileVersion) { $version = $info.FileVersion }
          $file = [IO.File]::OpenRead($exe)
          try {
            $reader = New-Object IO.BinaryReader($file)
            $file.Position = 60; $offset = $reader.ReadInt32(); $file.Position = $offset
            if ($reader.ReadUInt32() -ne 17744) { throw 'Invalid PE signature' }
            $machine = $reader.ReadUInt16()
            if ($machine -eq 332) { $bits = 32 } elseif ($machine -eq 34404) { $bits = 64 } else { throw 'Unsupported PE architecture' }
          } finally { $file.Dispose() }
          $sig = Get-AuthenticodeSignature -LiteralPath $exe
          $status = $sig.Status.ToString()
          $publisher = $status -eq 'Valid' -and $sig.SignerCertificate.Subject -match '(?:^|,\s*)O=\s*"?Autodesk,?\s+Inc\.?"?(?:,|$)'
        } catch { $status = 'VerificationError' }
      }
      [pscustomobject]@{ product = "AutoCAD $release ($product)"; version = $version; bits = $bits; signature = $status; publisherVerified = $publisher }
    }
  }
})
ConvertTo-Json -InputObject @($rows | Sort-Object product, version, bits, signature -Unique) -Compress
`

/** Scan without running any candidate or attempting CAD automation. */
export async function discoverWindowsCad(): Promise<CadNativeStatus> {
  if (process.platform !== 'win32') return { state: 'unsupported_platform', candidates: [] }
  try {
    const systemRoot = process.env.SystemRoot
    if (!systemRoot || !win32.isAbsolute(systemRoot)) throw new Error('Missing SystemRoot')
    const { stdout } = await promisify(execFile)(win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024 })
    const candidates: CadCandidate[] = JSON.parse(stdout)
    return { state: candidates.length ? 'detected' : 'not_installed', candidates }
  } catch {
    return { state: 'scan_failed', candidates: [] }
  }
}
