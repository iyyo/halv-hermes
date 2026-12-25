/** The version-independent COM registration can point to a different release. */
export const cadRunningInstanceScript = String.raw`
function GetRunningAutoCad {
  $lastMissing = $null
  foreach ($progId in 'AutoCAD.Application', 'AutoCAD.Application.23.1', 'AutoCAD.Application.23', 'AutoCAD.Application.25.1') {
    try { return [Runtime.InteropServices.Marshal]::GetActiveObject($progId) }
    catch {
      if ($_.Exception.GetBaseException().HResult -notin @(-2147221021, -2147221005)) { throw }
      $lastMissing = $_
    }
  }
  throw $lastMissing
}
function TestAutoCadProcess {
  $sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
  return [bool](Get-Process -Name acad -ErrorAction SilentlyContinue | Where-Object SessionId -eq $sessionId)
}
function StartAutoCad {
  try { return New-Object -ComObject AutoCAD.Application }
  catch {
    if ($_.Exception.GetBaseException().HResult -ne -2147221164) { throw }
    try { return New-Object -ComObject AutoCAD.Application.23.1 }
    catch {
      if ($_.Exception.GetBaseException().HResult -ne -2147221164) { throw }
      return New-Object -ComObject AutoCAD.Application.23
    }
  }
}
`
