/** Offline OCR of the PNG rendered by the desktop main process. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { win32 } from 'node:path'
import { z } from 'zod'

/** Word bounds in the original PNG, normalized to [0, 1] from the top left. */
export type ScanWord = { text: string; left: number; top: number; right: number; bottom: number }
type Recognition = { lines: ScanWord[][]; sideways: boolean }
type Mode = 'sheet' | 'table'

const maxWaitingOcr = 6
const pending = new Map<string, Promise<Recognition>>()
let tail: Promise<void> | undefined

const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const word = z.strictObject({
  text: z.string().trim().min(1),
  x: z.number().nonnegative(), y: z.number().nonnegative(),
  w: z.number().positive(), h: z.number().positive(),
})
const scan = z.strictObject({
  angle: z.number().nullable(), rotated: z.boolean(),
  width: z.int().positive().max(4096), height: z.int().positive().max(4096),
  lines: z.array(z.array(word).min(1)),
})

// Windows PowerShell bridges WinRT. Both pipes carry bytes, independent of the system code page.
const recognize = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$decoderType = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$engineType = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$resultType = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$task = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'
}
function Await($operation, $result) {
  $task.MakeGenericMethod($result).Invoke($null, @($operation)).GetAwaiter().GetResult()
}
$source = [IO.MemoryStream]::new()
[Console]::OpenStandardInput().CopyTo($source)
$source.Position = 0
$stream = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($source)
$decoder = Await ($decoderType::CreateAsync($stream)) $decoderType
$engine = $null
foreach ($language in ($engineType::AvailableRecognizerLanguages | Sort-Object { $_.LanguageTag -notlike 'en*' })) {
  $engine = $engineType::TryCreateFromLanguage($language)
  if ($null -ne $engine) { break }
}
if ($null -eq $engine) { exit 2 }
if ([Math]::Max($decoder.PixelWidth, $decoder.PixelHeight) * 2 -gt $engineType::MaxImageDimension) { exit 3 }
$table = $env:CAD_OCR_MODE -eq 'table'

# Clear long horizontal rules that touch small lettering. Latin-1 maps each Gray8 pixel
# to exactly one character, so match offsets stay in pixels and never wrap across rows.
function ClearRules($bitmap) {
  $width = $bitmap.PixelWidth
  $pixels = [byte[]]::new($width * $bitmap.PixelHeight)
  $buffer = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($pixels)
  $bitmap.CopyToBuffer($buffer)
  $encoding = [Text.Encoding]::GetEncoding(28591)
  $white = $encoding.GetBytes([string]::new([char]255, $width))
  $rule = [regex]'[\x00-\xF0]{96,}'
  for ($i = 0; $i -lt $pixels.Length; $i += $width) {
    foreach ($run in $rule.Matches($encoding.GetString($pixels, $i, $width))) {
      [Array]::Copy($white, 0, $pixels, ($i + $run.Index), $run.Length)
    }
  }
  $bitmap.CopyFromBuffer($buffer)
  return ,$pixels
}

# Give ambiguous field suffixes their own whitespace. Accept the second pass only
# when the field letter and its value are both read back at their own positions.
function ReadField($pixels, $width, $label, $value, $spacing) {
  $x = [int]$label.x
  $y = [int][Math]::Min($label.y, $value.y)
  $h = [int][Math]::Max(($label.y + $label.h), ($value.y + $value.h)) - $y
  $w = [int]($value.x + $value.w) - $x
  if ($h -lt 12 -or $h -gt 128 -or $w -gt 640 -or $value.x -le $label.x + $label.w) { return }
  $gap = [int]($h * $spacing)
  $stride = $w + 3 * $gap
  $length = $stride * ($h + 2 * $gap)
  $row = [Text.Encoding]::GetEncoding(28591).GetBytes([string]::new([char]255, $length))
  $split = [int]($label.w / 2)
  for ($i = 0; $i -lt $h; $i++) {
    $src = ($y + $i) * $width + $x
    $dest = ($i + $gap) * $stride + $gap
    if ($src -lt 0 -or $src + $w -gt $pixels.Length) { return }
    if ($pixels[$src + $split] -lt 200) { return }
    [Array]::Copy($pixels, $src, $row, $dest, $split)
    [Array]::Copy($pixels, ($src + $split), $row, ($dest + $split + $gap), ($w - $split))
  }
  $strip = $bitmapType::new('Gray8', $stride, ($h + 2 * $gap))
  try {
    $strip.CopyFromBuffer([System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($row))
    $retry = Await ($engine.RecognizeAsync($strip)) $resultType
    # The strip supplies text only. Retain the original, unskewed word box.
    if ($null -eq $retry.TextAngle -or [Math]::Abs($retry.TextAngle) -gt 5 -or $retry.Lines.Count -ne 1) { return }
    $parts = $retry.Lines[0].Words
    if ($parts.Count -ne 3 -or $parts[0].Text -cne $label.text.Substring(0,1) -or
        $parts[1].Text -notmatch '^[12]$' -or $parts[2].Text -ne $value.text) { return }
    if ($parts[0].BoundingRect.X -ge $split + $gap -or
        $parts[1].BoundingRect.X -lt $split + $gap -or
        $parts[1].BoundingRect.X -ge $label.w + 2 * $gap -or
        $parts[2].BoundingRect.X -le $label.w + 2 * $gap) { return }
    return $parts[0].Text + $parts[1].Text
  } finally {
    $strip.Dispose()
  }
}

function ReadPage([bool]$rotated) {
  $transform = [Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics.Imaging, ContentType=WindowsRuntime]::new()
  $transform.ScaledWidth = $decoder.PixelWidth * 2
  $transform.ScaledHeight = $decoder.PixelHeight * 2
  $transform.InterpolationMode = 'Cubic'
  # Narrow widely spaced lettering slightly on upright sheets to keep labels together.
  if (!$rotated -and !$table) { $transform.ScaledWidth = $decoder.PixelWidth * 1.55 }
  if ($rotated) { $transform.Rotation = 'Clockwise270Degrees' }
  $decode = $decoder.GetSoftwareBitmapAsync('Bgra8', 'Ignore', $transform, 'IgnoreExifOrientation', 'DoNotColorManage')
  $bitmap = Await $decode $bitmapType
  try {
    if (!$table) {
      $color = $bitmap
      $bitmap = $bitmapType::Convert($color, 'Gray8')
      $color.Dispose()
      $pixels = ClearRules $bitmap
    }
    $result = Await ($engine.RecognizeAsync($bitmap)) $resultType
    $count = 0
    $retries = 0
    $lines = @(foreach ($line in $result.Lines) {
      $words = @(foreach ($word in $line.Words) {
        $count++
        if ($count -gt 4096) { exit 3 }
        $rect = $word.BoundingRect
        @{ text = $word.Text; x = $rect.X; y = $rect.Y; w = $rect.Width; h = $rect.Height }
      })
      if (!$table -and $retries -lt 8 -and $result.TextAngle -eq 0 -and $words.Count -eq 2 -and
          $words[0].text -cmatch '^[DL]\?$' -and $words[1].text -match '^\d+(\.\d+)?$') {
        $retries++
        $field = ReadField $pixels $bitmap.PixelWidth $words[0] $words[1] 0.6
        if (!$field) {
          # JPEG artifacts can make OCR drop the first letter at a particular spacing.
          # Require both alternate spacings to agree on the complete field.
          $narrow = ReadField $pixels $bitmap.PixelWidth $words[0] $words[1] 0.5
          if ($narrow -and $narrow -ceq (ReadField $pixels $bitmap.PixelWidth $words[0] $words[1] 0.7)) {
            $field = $narrow
          }
        }
        if ($field) { $words[0].text = $field }
      }
      ,$words
    })
    @{ angle = $result.TextAngle; rotated = $rotated; width = $bitmap.PixelWidth; height = $bitmap.PixelHeight; lines = $lines }
  } finally {
    $bitmap.Dispose()
  }
}
$pages = @(
  ReadPage $false
  if (!$table) { ReadPage $true }
)
$json = ConvertTo-Json -Compress -Depth 6 -InputObject $pages
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
[Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
`

function originalWords(page: z.infer<typeof scan>): ScanWord[][] {
  // WinRT reports boxes in the deskewed frame. Discard ambiguous results.
  if (page.angle !== 0) return []
  return page.lines.map(line => line.map(({ text, x, y, w, h }) => {
    const left = x / page.width
    const top = y / page.height
    const right = (x + w) / page.width
    const bottom = (y + h) / page.height
    if (right > 1 || bottom > 1) throw new Error('OCR 字框越界。')
    if (!page.rotated) return { text, left, top, right, bottom }
    return { text, left: 1 - bottom, top: left, right: 1 - top, bottom: right }
  }))
}

/**
 * @param png Trusted PNG from precisionImage.
 * @param mode A sheet needs orientation detection. A horizontal table already has its grid removed.
 * @returns Original-image word boxes by line. Sideways means the selected OCR pass rotated 90° counterclockwise.
 * @throws If the local OCR service is unavailable, fails or exceeds its limits.
 */
export async function recognizeSourceWords(png: Buffer, mode: Mode = 'sheet'): Promise<Recognition> {
  if (png.length < 33 || png.length > 8 * 1024 * 1024 || !png.subarray(0, 16).equals(pngHeader)) {
    throw new Error('OCR 预览格式无效或超过 8 MiB。')
  }
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  if (!width || !height || width > 2048 || height > 2048) throw new Error('OCR 预览像素超限。')
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !win32.isAbsolute(root)) throw new Error('本机 OCR 需要 Windows。')
  const key = mode + ':' + createHash('sha256').update(png).digest('hex')
  const existing = pending.get(key)
  if (existing) return existing.then(result => structuredClone(result))
  if (pending.size >= 1 + maxWaitingOcr) {
    throw Object.assign(new Error('OCR 识别队列已满，请稍后重试。'), { code: 'OCR_BUSY' })
  }

  // Serialize WinRT workers across sheets and crops. Only a running worker spends its timeout.
  const input = Buffer.from(png)
  const start = () => runOcr(input, mode, root)
  const task = tail ? tail.then(start) : start()
  pending.set(key, task)
  const release = () => {
    pending.delete(key)
    if (!pending.size) tail = undefined
  }
  tail = task.then(release, release)
  return task
}

async function runOcr(png: Buffer, mode: Mode, root: string): Promise<Recognition> {
  const executable = win32.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(recognize, 'utf16le').toString('base64')]
  const output = await new Promise<Buffer>((resolve, reject) => {
    let inputError: Error | undefined
    const child = execFile(executable, args, {
      windowsHide: true, encoding: 'buffer', timeout: 15_000, maxBuffer: 1024 * 1024,
      env: { SystemRoot: root, CAD_OCR_MODE: mode },
    }, (error, stdout) => {
      if (inputError) reject(new Error('OCR 输入失败。', { cause: inputError }))
      else if (!error) resolve(stdout)
      else if (error.code === 2) reject(new Error('本机未安装可用的 OCR 语言。'))
      else if (error.code === 3 || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reject(new Error('OCR 资源超限。'))
      else reject(new Error(error.killed ? 'OCR 识别超时。' : '本机 OCR 识别失败。', { cause: error }))
    })
    child.stdin?.on('error', (error) => {
      inputError = error
      child.kill()
    })
    child.stdin?.end(png)
  })
  const pages = z.array(scan).min(1).max(2).parse(JSON.parse(output.toString('utf8')))
  // Keep one orientation to avoid duplicate marks. The original wins ties.
  let best: Recognition = { lines: [], sideways: false }
  let score = 0
  for (const page of pages) {
    const lines = originalWords(page)
    const length = lines.flat().reduce((sum, item) => sum + item.text.length, 0)
    if (length > score) {
      best = { lines, sideways: page.rotated }
      score = length
    }
  }
  return best
}
