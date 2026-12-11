/** Native readiness and uncertain draft controls for the desktop drawing card. */
import type { CadNativeStatus } from '../cad-native-status.ts'

const zh = document.documentElement.lang.startsWith('zh')

/** Localized planning progress shared by the native drawing panel. */
export const stages = {
  binding: zh ? '绑定绘图配置' : 'Binding drawing configuration',
  accepted: zh ? '任务已受理，正在规划' : 'Task accepted, planning',
  planning: zh ? '生成尺寸配方' : 'Planning dimensions',
  missing: zh ? '等待补充尺寸' : 'Missing dimensions',
  ready: zh ? '等待确认尺寸' : 'Awaiting dimension confirmation',
  failed: zh ? '绘图规划失败' : 'Drawing planning failed',
}

/** @returns Localized native connection diagnostic. */
export function nativeStatus(state: CadNativeStatus['state']): string {
  switch (state) {
    case 'detected': return zh ? '已检测到安装记录。绘图需通过许可、桥接和隔离试画核验。' : 'Installation detected. Drawing requires license, bridge and isolated test verification.'
    case 'not_installed': return zh ? '未找到 AutoCAD 安装记录' : 'No AutoCAD installation record found'
    case 'scan_failed': return zh ? '检测 AutoCAD 安装失败' : 'Could not check AutoCAD installations'
    case 'unsupported_platform': return zh ? 'AutoCAD 检测仅支持 Windows' : 'AutoCAD discovery requires Windows'
    case 'bridge_connected': return zh ? '只读桥接已连接，等待许可和隔离试画核验' : 'Read-only bridge connected. License and isolated drawing remain unverified.'
    case 'bridge_disconnected': return zh ? 'CAD 桥接未连接' : 'CAD bridge disconnected'
  }
}

/** @returns Localized readiness diagnosis that does not expose deployment configuration. */
export function nativeDiagnosis(status: CadNativeStatus): string | undefined {
  const missingExecutable = status.candidates.some(candidate => candidate.signature === 'MissingExecutable')
  if (status.failure === 'signature_rejected') {
    return zh ? 'CAD 绘图桥接组件未通过发布签名校验，已阻止连接。请更新桌面软件后重试；仍失败时联系支持并提供 CAD-BRIDGE-SIGNATURE。'
      : 'The CAD bridge failed its release-signature check, so connection was blocked. Update the desktop app and retry. Contact support with CAD-BRIDGE-SIGNATURE if it persists.'
  }
  if (status.failure === 'installation_missing' || missingExecutable) return zh
    ? '未找到已安装的绘图组件。请更新或重新安装桌面软件后重试；仍失败时联系支持并提供 CAD-INSTALL.'
    : 'The installed drawing component was not found. Update or reinstall the desktop app and retry. Contact support with CAD-INSTALL if it persists.'
  if (status.failure === 'version_rejected') return zh
    ? 'AutoCAD 版本信息无法通过校验。请更新桌面软件后重试；仍失败时联系支持并提供 CAD-VERSION.'
    : 'AutoCAD version validation failed. Update the desktop app and retry. Contact support with CAD-VERSION if it persists.'
  if (status.failure === 'architecture_rejected') return zh
    ? '检测到的 AutoCAD 程序位数不受支持。请安装受支持的 64 位版本后重试。'
    : 'The detected AutoCAD executable architecture is unsupported. Install a supported 64-bit version and retry.'
  if (status.failure === 'instance_start_failed') return zh
    ? '无法启动专属 AutoCAD 实例。请重试连接；仍失败时联系支持并提供 CAD-START。'
    : 'The dedicated AutoCAD instance could not start. Retry the connection and contact support with CAD-START if it persists.'
  if (status.failure === 'startup_timeout') return zh
    ? 'AutoCAD 启动连接超时，绘图保持关闭。请重试；仍失败时联系支持并提供 CAD-TIMEOUT。'
    : 'AutoCAD startup timed out, so drawing remains disabled. Retry and contact support with CAD-TIMEOUT if it persists.'
  if (status.failure === 'pipe_peer_rejected') return zh
    ? 'AutoCAD 连接进程身份校验失败，绘图保持关闭。请重试；仍失败时联系支持并提供 CAD-PEER。'
    : 'The AutoCAD connection process identity could not be verified, so drawing remains disabled. Retry and contact support with CAD-PEER if it persists.'
  if (status.failure === 'pipe_handshake_failed') return zh
    ? 'AutoCAD 安全连接未通过验证，绘图保持关闭。请重试；仍失败时联系支持并提供 CAD-HANDSHAKE.'
    : 'The secure AutoCAD connection could not be verified, so drawing remains disabled. Retry and contact support with CAD-HANDSHAKE if it persists.'
  if (status.failure === 'probe_failed') return zh
    ? 'AutoCAD 试画与保存校验未通过，绘图保持关闭。请重试；仍失败时联系支持并提供 CAD-PROBE.'
    : 'The disposable drawing and save check failed, so drawing remains disabled. Retry and contact support with CAD-PROBE if it persists.'
  if (status.failure === 'connection_lost') return zh
    ? 'AutoCAD 连接已中断，绘图保持关闭。请重试；仍失败时联系支持并提供 CAD-CONNECTION.'
    : 'The AutoCAD connection was lost, so drawing remains disabled. Retry and contact support with CAD-CONNECTION if it persists.'
  if (status.failure === 'unknown') return zh
    ? 'AutoCAD 初始化未完成，绘图保持关闭。请重试；仍失败时联系支持并提供 CAD-UNKNOWN.'
    : 'AutoCAD setup did not complete, so drawing remains disabled. Retry and contact support with CAD-UNKNOWN if it persists.'
  if (status.state === 'scan_failed') return zh
    ? '无法检查 AutoCAD 安装。请重试；仍失败时联系支持并提供 CAD-SCAN.'
    : 'AutoCAD installations could not be checked. Retry and contact support with CAD-SCAN if it persists.'
  if (status.state === 'unsupported_platform') return zh
    ? 'CAD 绘图仅支持 Windows 桌面版。' : 'CAD drawing is available on Windows desktop only.'
  if (status.state === 'not_installed') return zh
    ? '未发现 AutoCAD 安装。安装 AutoCAD 后重试，或联系支持并提供 CAD-NOT-INSTALLED。'
    : 'No AutoCAD installation was found. Install AutoCAD and retry, or contact support with CAD-NOT-INSTALLED.'
  if (status.candidates.some(candidate => candidate.signature !== 'Valid' && candidate.signature !== 'MissingExecutable')) return zh
    ? 'AutoCAD 主程序的 Authenticode 状态异常。仍可尝试专属实例连接；绘图桥接签名、管道身份和试画校验仍会强制检查。'
    : 'The AutoCAD executable Authenticode status is abnormal. A dedicated connection may still be attempted. The bridge signature, pipe identity and probe checks remain enforced.'
  return undefined
}

/** Offer reconciliation before retrying a draft whose creation receipt was lost. */
export function DraftRetry({ zh, ready, cancelled, retry }: { zh: boolean; ready: boolean; cancelled: boolean; retry: () => void }) {
  return <>
    <p role="alert">{zh ? '建图结果待核对，重试将先检查原任务草稿。' : 'Draft creation needs verification. Retry checks the existing task first.'}</p>
    {!cancelled && <button type="button" disabled={!ready} onClick={retry}>{zh ? '核对并重试建图' : 'Verify and retry draft'}</button>}
  </>
}
