import { execFile } from 'node:child_process'
import { extname, win32 } from 'node:path'
import { promisify } from 'node:util'
import { cadRunningInstanceScript } from './cad-running-instance.ts'

const run = promisify(execFile)

/** Read a user-selected drawing through AutoCAD's in-memory DWG database. */
export async function inspectLocalDwg(path: string, output?: string): Promise<string> {
  const systemRoot = process.env.SystemRoot
  if (process.platform !== 'win32' || !systemRoot || !win32.isAbsolute(systemRoot)) throw new Error('读取 DWG 需要 Windows AutoCAD')
  if (!win32.isAbsolute(path) || extname(path).toLowerCase() !== '.dwg') throw new Error('请选择本机 DWG 文件')
  const encodedPath = Buffer.from(path, 'utf8').toString('base64')
  const encodedOutput = Buffer.from(output ?? '', 'utf8').toString('base64')
  const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
${cadRunningInstanceScript}
$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))
$cad = GetRunningAutoCad
$output = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedOutput}'))
$major = [regex]::Match($cad.Version, '^[0-9]+').Value
if (!$major) { throw 'AutoCAD version could not be identified' }
$db = $cad.GetInterfaceObject("ObjectDBX.AxDbDocument.$major")
function WaitForCad {
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try { if ($cad.GetAcadState().IsQuiescent) { return } }
    catch {
      if ($_.Exception.GetBaseException().HResult -notin @(-2147418111, -2147417846)) { throw }
    }
    Start-Sleep -Milliseconds 500
  }
  throw 'AutoCAD is busy'
}
function ReadWhenReady($drawing) {
  for ($attempt = 0; ; $attempt++) {
    try { return (ReadDrawing $drawing) }
    catch {
      if ($attempt -ge 3 -or $_.Exception.GetBaseException().HResult -notin @(-2147418111, -2147417846)) { throw }
      Start-Sleep -Milliseconds 500
    }
  }
}
function ReadPlotSettings($layout) {
  [double]$numerator = 0
  [double]$denominator = 0
  $layout.GetCustomScale([ref]$numerator, [ref]$denominator)
  $windowMin = $windowMax = $null
  $layout.GetWindowToPlot([ref]$windowMin, [ref]$windowMax)
  ConvertTo-Json -InputObject @($layout.ConfigName, $layout.CanonicalMediaName, $layout.StyleSheet,
    $layout.PlotType, $layout.PaperUnits, $layout.PlotRotation, $layout.PlotOrigin,
    $layout.UseStandardScale, $layout.StandardScale, $numerator, $denominator,
    $windowMin, $windowMax, $layout.PlotWithPlotStyles) -Compress -Depth 5
}
function ReadDrawing($drawing) {
  $types = @{}
  $layers = @{}
  $dimensions = @()
  $labels = [Collections.Generic.List[object]]::new()
  $bounds = $null
  $records = [Collections.Generic.List[string]]::new()
  $model = $drawing.ModelSpace
  $count = $model.Count
  for ($index = 0; $index -lt $count; $index++) {
    $entity = $model.Item($index)
    $type = $entity.ObjectName
    $layer = $entity.Layer
    if (!$type -or !$layer) { throw [Runtime.InteropServices.COMException]::new('AutoCAD entity is temporarily unavailable', -2147418111) }
    $types[$type]++
    $layers[$layer]++
    if ($entity.ObjectName -like 'AcDb*Dimension' -and $dimensions.Count -lt 50) {
      $dimensions += @{ handle = $entity.Handle; value = $entity.Measurement }
    }
    if ($entity.ObjectName -in @('AcDbText', 'AcDbMText') -and $labels.Count -lt 50) {
      $labels.Add(@{ handle = $entity.Handle; text = [string]$entity.TextString })
    }
    $low = $high = $null
    $entity.GetBoundingBox([ref]$low, [ref]$high)
    $record = @($type, $layer, @($low), @($high))
    if ($entity.ObjectName -eq 'AcDbPolyline') {
      $coordinates = @($entity.Coordinates)
      $bulges = for ($i = 0; $i -lt $coordinates.Count / 2; $i++) { $entity.GetBulge($i) }
      $record += @($coordinates, [bool]$entity.Closed, @($bulges))
    }
    if ($type -eq 'AcDbMText') {
      # These extents depend on the font available on the current Windows host.
      $record = @($type, $layer, @($entity.InsertionPoint), $entity.Height, $entity.Width,
        $entity.Rotation, $entity.AttachmentPoint, [string]$entity.TextString, $entity.StyleName)
    } elseif ($type -eq 'AcDbText') { $record += [string]$entity.TextString }
    $records.Add((ConvertTo-Json -InputObject $record -Compress -Depth 6))
    if ($null -eq $bounds) { $bounds = @($low[0], $low[1], $high[0], $high[1]) }
    else {
      $bounds[0] = [Math]::Min($bounds[0], $low[0])
      $bounds[1] = [Math]::Min($bounds[1], $low[1])
      $bounds[2] = [Math]::Max($bounds[2], $high[0])
      $bounds[3] = [Math]::Max($bounds[3], $high[1])
    }
  }
  $records.Sort([StringComparer]::Ordinal)
  @{ modelEntities = $count; types = $types; layers = $layers;
     blocks = $drawing.Blocks.Count; dimensions = $dimensions; bounds = $bounds;
     labels = $labels.ToArray(); records = $records.ToArray() }
}
try {
  $db.Open($path)
  $source = ReadWhenReady $db
  $source.file = [IO.Path]::GetFileName($path)
  if ($output) {
    if ($source.modelEntities -eq 0) { throw 'Source model space is empty' }
    # Save the whole database so paper-space geometry and layout limits survive.
    WaitForCad
    $db.SaveAs($output)
    $sourceDocument = $cad.Documents | Where-Object { $_.FullName -eq $path } | Select-Object -First 1
    $openedSource = $null -eq $sourceDocument
    if ($openedSource) { $sourceDocument = $cad.Documents.Open($path, $true) }
    $plotSettings = @{}
    try {
      WaitForCad
      $units = $sourceDocument.GetVariable('INSUNITS')
      foreach ($layout in $sourceDocument.Layouts) {
        $plotSettings[$layout.Name] = ReadPlotSettings $layout
      }
    } finally { if ($openedSource) { WaitForCad; $sourceDocument.Close($false) } }
    WaitForCad
    $outputDocument = $cad.Documents.Open($output, $true)
    try {
      WaitForCad
      if ($outputDocument.GetVariable('INSUNITS') -ne $units) { throw 'Reopened DWG units differ from source' }
      $source.insunits = $units
      foreach ($name in $plotSettings.Keys) {
        if ((ReadPlotSettings $outputDocument.Layouts.Item($name)) -cne $plotSettings[$name]) {
          throw "Reopened DWG plot settings differ for layout $name"
        }
      }
      $source.verifiedPlotLayouts = @($plotSettings.Keys | Sort-Object)
    } finally { WaitForCad; $outputDocument.Close($false) }
    WaitForCad
    $reopened = $cad.GetInterfaceObject("ObjectDBX.AxDbDocument.$major")
    try {
      for ($attempt = 0; ; $attempt++) {
        try { $reopened.Open($output); break }
        catch {
          if ($attempt -ge 5 -or $_.Exception.GetBaseException().HResult -notin @(-2147418111, -2147417846)) { throw }
          Start-Sleep -Milliseconds 500
        }
      }
      $result = ReadWhenReady $reopened
      if ([string]::Join([char]10, $source.records) -cne [string]::Join([char]10, $result.records)) {
        throw 'Reopened DWG entity comparison failed'
      }
      $source.verifiedEntities = $result.modelEntities
      $source.reopenedBounds = $result.bounds
      $source.output = $output
    } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($reopened) }
  }
  $source.Remove('records')
  $source | ConvertTo-Json -Depth 5 -Compress
} finally {
  [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($db)
}
`
  const { stdout } = await run(win32.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { timeout: 90_000, maxBuffer: 1024 * 1024, windowsHide: true })
  const result: unknown = JSON.parse(stdout.trim())
  return JSON.stringify(result)
}
