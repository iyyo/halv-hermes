import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { renderEvidence } from './cad-precision-output.ts'
import type { PrecisionReview } from './cad-precision-contract.ts'

const maxEdge = 2048
const maxPngBytes = 8 * 1024 * 1024
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

// Windows PowerShell exposes WinRT through .NET Framework. Only binary data crosses the pipes.
const render = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$pdfType = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]
$tasks = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1
}
$loadTask = $tasks | Where-Object { $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1' }
$renderTask = $tasks | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' }
$source = [IO.MemoryStream]::new()
[Console]::OpenStandardInput().CopyTo($source)
$source.Position = 0
$inputStream = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($source)
$load = $pdfType::LoadFromStreamAsync($inputStream)
$doc = $loadTask.MakeGenericMethod($pdfType).Invoke($null, @($load)).GetAwaiter().GetResult()
$index = [int]$env:CAD_PAGE - 1
if ($index -ge $doc.PageCount) { exit 2 }
$page = $doc.GetPage($index)
$width = $page.Size.Width
$height = $page.Size.Height
if ($width -le 0 -or $height -le 0) { exit 3 }
function RenderPage([int]$edge) {
  $scale = $edge / [Math]::Max($width, $height)
  $options = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType=WindowsRuntime]::new()
  $options.DestinationWidth = [Math]::Max(1, [int]($width * $scale))
  $options.DestinationHeight = [Math]::Max(1, [int]($height * $scale))
  $png = [IO.MemoryStream]::new()
  $outputStream = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($png)
  $action = $page.RenderToStreamAsync($outputStream, $options)
  $null = $renderTask.Invoke($null, @($action)).GetAwaiter().GetResult()
  return $png
}
# WinRT scales destination units by the display DPI, even in a headless process.
$probe = (RenderPage 96).ToArray()
[Array]::Reverse($probe, 16, 4)
[Array]::Reverse($probe, 20, 4)
$dpi = [Math]::Max([BitConverter]::ToUInt32($probe, 16), [BitConverter]::ToUInt32($probe, 20))
$png = RenderPage ([Math]::Floor([int]$env:CAD_EDGE * 96 / $dpi))
$png.WriteTo([Console]::OpenStandardOutput())
`

/** Render a one-based local PDF page for precision review. */
export async function precisionImage(pdf: Buffer, page: number) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 0x7fffffff) throw new Error('PDF 页码无效。')
  if (!pdf.length || pdf.length > 32 * 1024 * 1024) throw new Error('PDF 为空或超过 32 MiB。')
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !win32.isAbsolute(root)) throw new Error('PDF 预览需要 Windows。')
  const executable = win32.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(render, 'utf16le').toString('base64')]
  const png = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(executable, args, {
      windowsHide: true, encoding: 'buffer', timeout: 15_000, maxBuffer: maxPngBytes,
      env: { SystemRoot: root, CAD_PAGE: String(page), CAD_EDGE: String(maxEdge) },
    }, (error, stdout) => {
      if (!error) resolve(stdout)
      else if (error.code === 2) reject(new Error('PDF 页码超出范围。'))
      else if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reject(new Error('PDF 预览超过 8 MiB。'))
      else reject(new Error(error.killed ? 'PDF 预览超时。' : 'PDF 页面渲染失败。'))
    })
    child.stdin?.on('error', () => child.kill())
    child.stdin?.end(pdf)
  })
  return pngImage(png)
}

/** Regenerate the selected geometry from the verified DWG, never from renderer-supplied coordinates. */
export async function viewImage(script: string, dwg: string, digest: string,
  match: NonNullable<PrecisionReview['viewMatches']>[number]) {
  const png = await renderEvidence(script, dwg, digest, 'cad_view_preview.py', { ...match, pdfLocation: undefined })
  return pngImage(png)
}

function pngImage(png: Buffer) {
  if (png.length < 33 || !png.subarray(0, 16).equals(pngHeader)) throw new Error('预览格式无效。')
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  if (!width || !height || width > maxEdge || height > maxEdge) throw new Error('预览像素超限。')
  return { data: png.toString('base64'), mediaType: 'image/png' as const, width, height }
}
