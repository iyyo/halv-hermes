/** Native readiness and uncertain draft controls for the desktop drawing card. */
import type { ComponentProps } from 'react'
import type { CadNativeStatus } from '../cad-native-status.ts'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopAccordion } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconLinkOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'

/** Localized planning progress shared by the native drawing panel. */
export const stages = (zh: boolean) => ({
  binding: zh ? '绑定绘图配置' : 'Binding drawing configuration',
  accepted: zh ? '任务已受理，正在规划' : 'Task accepted, planning',
  planning: zh ? '生成尺寸配方' : 'Planning dimensions',
  missing: zh ? '等待补充尺寸' : 'Missing dimensions',
  ready: zh ? '等待确认尺寸' : 'Awaiting dimension confirmation',
  failed: zh ? '绘图规划失败' : 'Drawing planning failed',
})

/** @returns Localized native connection diagnostic. */
export function nativeStatus(state: CadNativeStatus['state'], zh: boolean): string {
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
export function nativeDiagnosis(status: CadNativeStatus, zh = false): string | undefined {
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
    ? 'AutoCAD 主程序签名异常，仍可尝试连接。连接时会校验桥接签名、管道身份和试画结果。'
    : 'The AutoCAD executable Authenticode status is abnormal. A dedicated connection may still be attempted. The bridge signature, pipe identity and probe checks remain enforced.'
  return undefined
}

const renderDetails: ComponentProps<typeof DesktopAccordion.Trigger>['render'] = (props, { open }) => (
  <Button {...props} size="sm">
    {props.children}
    {open ? <IconChevronUpOutlineRegular size={14} /> : <IconChevronDownOutlineRegular size={14} />}
  </Button>
)

/** Keep blocking issues visible and put installation metadata behind an explicit toggle. */
export function NativeConnection({ native, zh, ready, checking, unavailable, connect }: {
  native: CadNativeStatus | undefined
  zh: boolean
  ready: boolean
  checking: boolean
  unavailable: string
  connect: () => void
}) {
  const status = ready ? (zh ? 'AutoCAD 已就绪' : 'AutoCAD ready') : unavailable
  if (!native) return <p className={fields.hint} role="status">{status}</p>
  const diagnosis = nativeDiagnosis(native, zh)
  const signatureWarning = diagnosis && !native.failure &&
    (native.state === 'detected' || native.state === 'bridge_connected') &&
    native.candidates.every(candidate => candidate.signature !== 'MissingExecutable')
  let details = zh ? '连接详情' : 'Connection details'
  if (signatureWarning) details = zh ? '主程序签名异常' : 'Signature warning'
  let action = zh ? '连接 AutoCAD' : 'Connect to AutoCAD'
  if (native.failure) action = zh ? '重试连接' : 'Retry connection'
  if (checking) action = zh ? '正在连接…' : 'Connecting…'
  return <DesktopAccordion.Root<string> keepMounted>
    <DesktopAccordion.Item value="diagnostics" className={fields.field}>
      <div className="halv-connection-row">
        <span role="status" className={fields.head}>
          <StateDot state={ready ? 'done' : checking ? 'ongoing' : 'warning'} />
          <span className={fields.label}>{status}</span>
        </span>
        <DesktopAccordion.Header className={modal.title}>
          <DesktopAccordion.Trigger render={renderDetails}>{details}</DesktopAccordion.Trigger>
        </DesktopAccordion.Header>
        {!ready && <Button size="sm" variant="outline" className="halv-connect" icon={<IconLinkOutlineRegular size={16} />}
          disabled={checking} onClick={connect}>{action}</Button>}
      </div>
      {diagnosis && !signatureWarning && <p className={fields.invalid} role="alert">{diagnosis}</p>}
      <DesktopAccordion.Panel>
        <div className={fields.help}>
          {ready && <p>{zh ? '绘图连接已就绪，可提交法兰尺寸。' : 'Ready to submit flange dimensions.'}</p>}
          {!ready && !diagnosis && <p>{nativeStatus(native.state, zh)}</p>}
          {signatureWarning && <p role="status">{diagnosis}</p>}
          {native.candidates.map((candidate, index) =>
            <p key={`${candidate.product}:${candidate.version}:${index}`}>
              {candidate.product} · {candidate.version} · {candidate.bits === null ? (zh ? '位数未知' : 'Unknown architecture') : `${candidate.bits}-bit`} · {candidate.publisherVerified
                ? (zh ? 'Autodesk Authenticode 有效' : 'Autodesk Authenticode valid')
                : `${zh ? '主程序签名警告' : 'Executable signature warning'} (${candidate.signature})`}
            </p>)}
        </div>
      </DesktopAccordion.Panel>
    </DesktopAccordion.Item>
  </DesktopAccordion.Root>
}

/** Offer reconciliation before retrying a draft whose creation receipt was lost. */
export function DraftRetry({ zh, ready, cancelled, retry }: { zh: boolean; ready: boolean; cancelled: boolean; retry: () => void }) {
  return <>
    <p className={fields.invalid} role="alert">
      {zh ? '建图结果待核对，重试将先检查原任务草稿。' : 'Draft creation needs verification. Retry checks the existing task first.'}
    </p>
    {!cancelled && <Button size="sm" variant="outline" disabled={!ready} onClick={retry}>{zh ? '核对并重试建图' : 'Verify and retry draft'}</Button>}
  </>
}
