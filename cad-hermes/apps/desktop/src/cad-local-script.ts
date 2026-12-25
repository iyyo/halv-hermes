/** Fixed automation code. Drawing input is JSON on stdin, never executable code. */
import { cadRunningInstanceScript } from './cad-running-instance.ts'

export const cadLocalScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$stage = 'connect'
$document = $null
$count = 0
$retryExhausted = $false
function Point($value) { return ,([double[]]@($value[0], $value[1], 0)) }
${cadRunningInstanceScript}
function InvokeCadWhenReady([scriptblock]$operation) {
  $rejections = 0
  while ($true) {
    try { return & $operation }
    catch {
      $cause = $_.Exception
      while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
      if ($cause.HResult -notin @(-2147418111, -2147417846)) { throw }
      if ($rejections -ge 3) {
        $script:retryExhausted = $true
        throw
      }
      $rejections++
      Start-Sleep -Milliseconds 500
    }
  }
}
try {
  $job = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $request = $job.drawing
  $deadline = [DateTime]::UtcNow.AddSeconds(90)
  $attachDeadline = [DateTime]::UtcNow.AddSeconds(8)
  $cad = $null
  $launched = $false
  while ($null -eq $cad) {
    try { $cad = InvokeCadWhenReady { GetRunningAutoCad } }
    catch {
      if ($retryExhausted) { throw }
      if (!$launched -and !(TestAutoCadProcess)) {
        $launched = $true
        try { $cad = InvokeCadWhenReady { StartAutoCad } } catch {
          if ($retryExhausted) { throw }
          if ($_.Exception.HResult -eq -2147221164) {
            if (Get-Process -Name acad -ErrorAction SilentlyContinue) {
              throw '检测到 AutoCAD 已运行，但无法连接自动化接口。'
            }
            @{ unavailable = $true } | ConvertTo-Json -Compress
            exit 0
          }
          if ($_.Exception.HResult -ne -2147418111) { throw }
        }
      }
    }
    if ($null -eq $cad) {
      if (!$launched -and [DateTime]::UtcNow -gt $attachDeadline) {
        throw '无法连接当前 Windows 会话中的 AutoCAD。请确认已打开 AutoCAD 主窗口并处理其中的提示。'
      }
      if ([DateTime]::UtcNow -gt $deadline) { throw 'AutoCAD 启动超时，请检查 CAD 启动窗口和授权提示。' }
      Start-Sleep -Milliseconds 500
    }
  }
  InvokeCadWhenReady { $cad.Visible = $true }
  while (!(InvokeCadWhenReady { $cad.GetAcadState().IsQuiescent })) {
    if ([DateTime]::UtcNow -gt $deadline) { throw 'AutoCAD 正忙，请结束当前命令后重试。' }
    Start-Sleep -Milliseconds 500
  }
  $stage = 'document'
  [Console]::Error.WriteLine('connected')
  InvokeCadWhenReady { $null = $cad.Documents.Add() }
  $document = InvokeCadWhenReady { ,$cad.ActiveDocument }
  if ($null -eq $document) { throw 'AutoCAD 未返回新建文档' }
  InvokeCadWhenReady { $document.ActiveSpace = 1 }
  InvokeCadWhenReady { $document.SetVariable('INSUNITS', 4) }
  $fontPath = Join-Path $env:SystemRoot 'Fonts\simhei.ttf'
  if (!(Test-Path -LiteralPath $fontPath)) { throw '系统缺少 SimHei 中文字体，无法保证图纸文字正确显示' }
  $standardStyle = InvokeCadWhenReady { ,$document.TextStyles.Item('Standard') }
  InvokeCadWhenReady { $standardStyle.FontFile = $fontPath }
  InvokeCadWhenReady { $document.Activate() }
  $space = InvokeCadWhenReady { ,$document.ModelSpace }
  $stage = 'draw'
  $layers = @{}
  foreach ($item in $request.entities) {
    $entity = $null
    $relatedEntities = [Collections.Generic.List[object]]::new()
    switch ($item.type) {
      'line' { $entity = InvokeCadWhenReady { $space.AddLine((Point $item.start), (Point $item.end)) } }
      'circle' { $entity = InvokeCadWhenReady { $space.AddCircle((Point $item.center), [double]$item.radius) } }
      'arc' { $entity = InvokeCadWhenReady { $space.AddArc((Point $item.center), [double]$item.radius, [double]$item.start_angle * [Math]::PI / 180, [double]$item.end_angle * [Math]::PI / 180) } }
      'polyline' {
        $coordinates = [Collections.Generic.List[double]]::new()
        foreach ($point in $item.points) { $coordinates.Add($point[0]); $coordinates.Add($point[1]) }
        $entity = InvokeCadWhenReady { $space.AddLightWeightPolyline([double[]]$coordinates.ToArray()) }
        InvokeCadWhenReady { $entity.Closed = [bool]$item.closed }
      }
      'spline' {
        $coordinates = [Collections.Generic.List[double]]::new()
        foreach ($point in $item.points) { $coordinates.Add($point[0]); $coordinates.Add($point[1]); $coordinates.Add(0) }
        $entity = InvokeCadWhenReady { $space.AddSpline([double[]]$coordinates.ToArray(), [double[]]@(0,0,0), [double[]]@(0,0,0)) }
      }
      'text' {
        $text = ([string]$item.text).Replace('⌀', '%%c')
        $entity = InvokeCadWhenReady { $space.AddText($text, (Point $item.insert), [double]$item.height) }
        if ($item.rotation) { InvokeCadWhenReady { $entity.Rotation = [double]$item.rotation * [Math]::PI / 180 } }
      }
      'linear_dimension' { $entity = InvokeCadWhenReady { $space.AddDimRotated((Point $item.start), (Point $item.end), (Point $item.base), [double]$item.angle * [Math]::PI / 180) } }
      'feature_control_frame' {
        $x = [double]$item.insert[0]
        $y = [double]$item.insert[1]
        $height = [double]$item.height
        $cursor = $x
        $totalWidth = 0.0
        for ($cellIndex = 0; $cellIndex -lt $item.cells.Count; $cellIndex++) {
          $totalWidth = [double]$totalWidth + [double]$item.cells[$cellIndex].width
        }
        $bottomStart = Point @($x, $y)
        $bottomEnd = Point @(([double]$x + [double]$totalWidth), $y)
        $topStart = Point @($x, ([double]$y + [double]$height))
        $topEnd = Point @(([double]$x + [double]$totalWidth), ([double]$y + [double]$height))
        $entity = InvokeCadWhenReady { $space.AddLine($bottomStart, $bottomEnd) }
        $relatedEntities.Add($entity)
        $relatedEntities.Add((InvokeCadWhenReady { $space.AddLine($topStart, $topEnd) }))
        foreach ($cell in $item.cells) {
          $cellWidth = [double]$cell.width
          $cellBottom = Point @($cursor, $y)
          $cellTop = Point @($cursor, ([double]$y + [double]$height))
          $relatedEntities.Add((InvokeCadWhenReady { $space.AddLine($cellBottom, $cellTop) }))
          if ($cell.symbol) {
            $symbols = @{ straightness = '—'; flatness = '▱'; circularity = '○'; cylindricity = '⌭'; profile_line = '⌒'; profile_surface = '⌓'; parallelism = '∥'; perpendicularity = '⟂'; angularity = '∠'; position = '⌖'; concentricity = '◎'; symmetry = '≡'; circular_runout = '↗'; total_runout = '↗' }
            $label = $symbols[[string]$cell.symbol]
          } elseif ($cell.value) { $label = [string]$cell.value }
          else { $label = [string]$cell.datum }
          $textInsert = Point @(([double]$cursor + 0.45), ([double]$y + 0.45))
          $textHeight = [Math]::Min($height * 0.58, $cellWidth * 0.62)
          $relatedEntities.Add((InvokeCadWhenReady { $space.AddText($label, $textInsert, $textHeight) }))
          $cursor = [double]$cursor + [double]$cellWidth
        }
        $rightBottom = Point @($cursor, $y)
        $rightTop = Point @($cursor, ([double]$y + [double]$height))
        $relatedEntities.Add((InvokeCadWhenReady { $space.AddLine($rightBottom, $rightTop) }))
      }
      default { throw '不支持的 CAD 图元' }
    }
    if ($item.layer) {
      $layerName = [string]$item.layer
      if (!$layers.ContainsKey($layerName)) {
        InvokeCadWhenReady { [void]$document.Layers.Add($layerName) }
        $layers[$layerName] = $true
      }
      if ($relatedEntities.Count -eq 0) { $relatedEntities.Add($entity) }
      foreach ($drawingEntity in $relatedEntities) { InvokeCadWhenReady { $drawingEntity.Layer = $layerName } }
    }
    $count++
    if ($count -eq 1 -or $count % 20 -eq 0 -or $count -eq $request.entities.Count) {
      if ($count -eq 1) { InvokeCadWhenReady { $cad.ZoomExtents() } }
      [Console]::Error.WriteLine("draw:$count")
    }
  }
  $stage = 'verify'
  $actual = InvokeCadWhenReady { $space.Count }
  if ($actual -lt $request.entities.Count) { throw 'CAD 实际图元数与请求不一致' }
  InvokeCadWhenReady { $document.Regen(1) }
  if ($request.sheet -and $request.sheet.bounds.Count -eq 4) {
    $sheetBounds = $request.sheet.bounds
    $entityIndex = 0
    foreach ($drawingEntity in $space) {
      $entityIndex++
      $minimum = $null
      $maximum = $null
      InvokeCadWhenReady { $drawingEntity.GetBoundingBox([ref]$minimum, [ref]$maximum) }
      if ($null -eq $minimum -or $null -eq $maximum -or $minimum.Count -lt 2 -or $maximum.Count -lt 2) {
        throw "CAD 图元 $entityIndex 无法读取包围盒，图纸未保存"
      }
      if ([double]$minimum[0] -lt [double]$sheetBounds[0] - 0.25 -or
          [double]$minimum[1] -lt [double]$sheetBounds[1] - 0.25 -or
          [double]$maximum[0] -gt [double]$sheetBounds[2] + 0.25 -or
          [double]$maximum[1] -gt [double]$sheetBounds[3] + 0.25) {
        throw "CAD 图元 $entityIndex 超出图框，图纸未保存"
      }
    }
  }
  InvokeCadWhenReady { $cad.ZoomExtents() }
  $stage = 'save'
  InvokeCadWhenReady { $document.SaveAs([string]$job.dwgPath) }
  $stage = 'plot'
  $layout = InvokeCadWhenReady { $document.Layouts.Item('Model') }
  InvokeCadWhenReady { $layout.ConfigName = 'DWG To PDF.pc3' }
  InvokeCadWhenReady { $layout.RefreshPlotDeviceInfo() }
  $mediaNames = InvokeCadWhenReady { $layout.GetCanonicalMediaNames() }
  $a4Landscape = $mediaNames | Where-Object { $_ -match '^ISO_A4_\(297\.00_x_210\.00_MM\)$' } | Select-Object -First 1
  if (!$a4Landscape) { throw 'AutoCAD PDF 设备不支持横向 A4 纸张' }
  InvokeCadWhenReady { $layout.CanonicalMediaName = $a4Landscape }
  InvokeCadWhenReady { $layout.PlotRotation = 0 }
  if ($request.sheet -and $request.sheet.bounds.Count -eq 4) {
    $sheetBounds = $request.sheet.bounds
    $windowMinimum3d = InvokeCadWhenReady { ,$document.Utility.TranslateCoordinates([double[]]@([double]$sheetBounds[0], [double]$sheetBounds[1], 0), 0, 2, $false) }
    $windowMaximum3d = InvokeCadWhenReady { ,$document.Utility.TranslateCoordinates([double[]]@([double]$sheetBounds[2], [double]$sheetBounds[3], 0), 0, 2, $false) }
    $windowMinimum = [double[]]@($windowMinimum3d[0], $windowMinimum3d[1])
    $windowMaximum = [double[]]@($windowMaximum3d[0], $windowMaximum3d[1])
    InvokeCadWhenReady { $layout.SetWindowToPlot($windowMinimum, $windowMaximum) }
    InvokeCadWhenReady { $layout.PlotType = 4 }
  } else {
    InvokeCadWhenReady { $layout.PlotType = 1 }
  }
  InvokeCadWhenReady { $layout.CenterPlot = $true }
  InvokeCadWhenReady { $layout.UseStandardScale = $true }
  InvokeCadWhenReady { $layout.StandardScale = 0 }
  InvokeCadWhenReady { $document.Regen(1) }
  $backgroundPlot = InvokeCadWhenReady { $document.GetVariable('BACKGROUNDPLOT') }
  try {
    InvokeCadWhenReady { $document.SetVariable('BACKGROUNDPLOT', [int16]0) }
    if (!(InvokeCadWhenReady { $document.Plot.PlotToFile([string]$job.pdfPath) })) { throw 'AutoCAD PDF 输出失败' }
  } finally {
    InvokeCadWhenReady { $document.SetVariable('BACKGROUNDPLOT', $backgroundPlot) }
  }
  @{ document = $document.Name; entityCount = $count; visible = [bool]$cad.Visible; units = 'mm' } | ConvertTo-Json -Compress
} catch {
  $name = $null
  if ($null -ne $document) { try { $name = $document.Name } catch {} }
  @{ error = $_.Exception.Message; stage = $stage; document = $name; completedEntities = $count; entityType = $item.type; scriptLine = $_.InvocationInfo.ScriptLineNumber; retryExhausted = $retryExhausted } | ConvertTo-Json -Compress
  exit 1
}
`
