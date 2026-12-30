/** 检验报告只依据已校验图版中的尺寸异常决定是否拦截。 */
import { auditBalloonCandidates } from './cad-audit-balloons.ts'

/**
 * @param versionId 与所选交付记录核对过的图版 ID。
 * @param report 同一次读取获得的补充审图记录，旧版图纸可缺省。
 * @throws 手改尺寸冲突或高危尺寸异常阻止创建和下载，包括没有对应气泡的异常。
 */
export function assertReportDimensions(versionId: string, report: unknown) {
  if (report == null) return
  const { candidates, unmatchedAnomalies } = auditBalloonCandidates(report)
  const reasons = new Set<string>()
  const handles = new Set<string>()
  function check(conflict: boolean, severity: string, handle: string | null) {
    if (conflict) reasons.add('手改尺寸冲突')
    else if (/^(?:high|critical)$/iu.test(severity)) reasons.add('高危尺寸异常')
    else return
    if (handle) handles.add(handle)
  }
  for (const { status, anomaly, sourceHandle } of candidates) {
    if (anomaly) check(status === 'conflict', anomaly.severity, anomaly.handle || sourceHandle)
  }
  for (const anomaly of unmatchedAnomalies) {
    check(anomaly.kind === 'manual_override_mismatch', anomaly.severity, anomaly.handle)
  }
  if (!reasons.size) return

  const locations = handles.size ? '句柄 ' + [...handles].join('、') : '缺少原图句柄'
  const reason = [...reasons].join('、')
  throw new Error(`图版 ${versionId} 存在${reason}（${locations}），已暂停生成和导出检验报告。请在图纸复核中核对标注与实际几何，修正后重新出图并选择新版生成报告。`)
}
