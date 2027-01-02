import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { renderEvidence } from './cad-precision-output.ts'
import { digest } from './cad-precision-record.ts'
import type { PrecisionReview } from './cad-precision-contract.ts'

const maxEdge = 2048
const maxPngBytes = 8 * 1024 * 1024
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const maxPdfProcesses = 2
const maxWaitingPages = 4
let activePdfProcesses = 0
const waitingPages: Array<() => void> = []
type PdfFrame = { left: number; bottom: number; width: number; height: number; rotation: 0 | 90 | 180 | 270 }
type PreviewSource = { pdf: Buffer; pages: Map<number, ReturnType<typeof renderPage>> }
const pendingPdfs = new Map<string, PreviewSource>()

// Keep stdout exclusively for PNG bytes. A concurrent draft may join an ordinary preview.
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
$crop = $page.Dimensions.CropBox
$media = $page.Dimensions.MediaBox
$boxes = @($crop.X, $crop.Y, $crop.Width, $crop.Height, $media.X, $media.Y, $media.Width, $media.Height, ([int]$page.Rotation * 90))
[Console]::Error.WriteLine('CAD_FRAME ' + (ConvertTo-Json -InputObject $boxes -Compress))
`

// WinRT reports both boxes in absolute, unrotated DIPs with Y measured from the bottom.
// The rendered area is their intersection. Round away single-precision noise in PDF points.
function pdfFrame(stderr?: Buffer): PdfFrame | undefined {
  if (!stderr) return
  const values = /^CAD_FRAME \[([\d.,eE+-]+)\]$/mu.exec(stderr.toString())?.[1]?.split(',').map(Number)
  if (values?.length !== 9 || !values.every(Number.isFinite)) return
  const [x, y, w, h, mediaX, mediaY, mediaWidth, mediaHeight, rotation] = values as
    [number, number, number, number, number, number, number, number, number]
  if (rotation !== 0 && rotation !== 90 && rotation !== 180 && rotation !== 270) return
  const points = (dip: number) => Math.round(dip * 750) / 1000
  const left = Math.max(x, mediaX)
  const bottom = Math.max(y, mediaY)
  const width = points(Math.min(x + w, mediaX + mediaWidth) - left)
  const height = points(Math.min(y + h, mediaY + mediaHeight) - bottom)
  if (width <= 0 || height <= 0) return
  return { left: points(left), bottom: points(bottom), width, height, rotation }
}

/** Render a one-based local PDF page for precision review. */
export async function precisionImage(pdf: Buffer, page: number, includeFrame = false) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 0x7fffffff) throw new Error('PDF 页码无效。')
  if (!pdf.length || pdf.length > 32 * 1024 * 1024) throw new Error('PDF 为空或超过 32 MiB。')
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !win32.isAbsolute(root)) throw new Error('PDF 预览需要 Windows。')
  const hash = digest(pdf)
  let source = pendingPdfs.get(hash)
  let preview = source?.pages.get(page)
  if (!preview) {
    if (waitingPages.length >= maxWaitingPages) throw new Error('PDF 预览队列已满，请稍后重试。')
    if (!source) {
      // Keep one immutable input for all queued pages, even if the caller reuses its buffer.
      source = { pdf: Buffer.from(pdf), pages: new Map() }
      pendingPdfs.set(hash, source)
    }
    preview = schedulePage(source, hash, page, root)
    source.pages.set(page, preview)
  }
  const { image, frame } = await preview
  return { ...image, ...(includeFrame && frame ? { frame: { ...frame } } : {}) }
}

async function schedulePage(source: PreviewSource, hash: string, page: number, root: string) {
  if (activePdfProcesses < maxPdfProcesses) activePdfProcesses++
  else await new Promise<void>(resolve => waitingPages.push(resolve))
  try {
    return await renderPage(source.pdf, page, root)
  } finally {
    source.pages.delete(page)
    if (!source.pages.size) pendingPdfs.delete(hash)
    // Hand the occupied slot directly to the oldest waiting page.
    const next = waitingPages.shift()
    if (next) next()
    else activePdfProcesses--
  }
}

async function renderPage(pdf: Buffer, page: number, root: string) {
  const executable = win32.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(render, 'utf16le').toString('base64')]
  const { png, stderr } = await new Promise<{ png: Buffer; stderr: Buffer }>((resolve, reject) => {
    const child = execFile(executable, args, {
      windowsHide: true, encoding: 'buffer', timeout: 15_000, maxBuffer: maxPngBytes,
      env: { SystemRoot: root, CAD_PAGE: String(page), CAD_EDGE: String(maxEdge) },
    }, (error, stdout, stderr) => {
      if (!error) resolve({ png: stdout, stderr })
      else if (error.code === 2) reject(new Error('PDF 页码超出范围。'))
      else if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reject(new Error('PDF 预览超过 8 MiB。'))
      else reject(new Error(error.killed ? 'PDF 预览超时。' : 'PDF 页面渲染失败。'))
    })
    child.stdin?.on('error', () => child.kill())
    child.stdin?.end(pdf)
  })
  return { image: pngImage(png), frame: pdfFrame(stderr) }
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
