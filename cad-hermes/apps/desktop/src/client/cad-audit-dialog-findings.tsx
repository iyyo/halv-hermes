import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { AuditIssue, DrawingAudit } from '../cad-audit-contract.ts'

const zh = {
  dimension: '尺寸异常', error: '规范错误', warning: '规范警告', review: '待核对',
  filter: '问题分类', all: '全部问题', local: '图版复核',
  localHint: '仅核对本地图版与 DWG 回读。启用卖鱼佬 CAD 后可重新审图。',
  missingHint: '仅显示本版要求和特性清单。缺少 DWG 回读，重新出图后可复查。',
}
const en: typeof zh = {
  dimension: 'Dimensions', error: 'Errors', warning: 'Warnings', review: 'Needs review',
  filter: 'Issue category', all: 'All issues', local: 'Revision review',
  localHint: 'Only the local revision and DWG readback were checked. Enable Maiyulao CAD to run the audit again.',
  missingHint: 'Only the saved requirements and feature list are available. Regenerate the drawing to obtain a DWG readback and recheck.',
}
export const auditLabels = { zh, en }

function Issue({ item, labels }: { item: AuditIssue; labels: typeof zh }) {
  const urgent = item.category === 'dimension' || item.category === 'error'
  return <article className={fields.field}>
    <div className={fields.head}>
      <span className={fields.label}>{item.title}</span>
      <Tag tone={urgent ? 'danger' : 'warning'}>{labels[item.category]}</Tag>
    </div>
    {item.detail && <div>{item.detail}</div>}
    {item.location && <div className={fields.hint}>{item.location}</div>}
  </article>
}

function KernelSummary({ audit }: { audit: DrawingAudit }) {
  return <>
    <div className={fields.head}>
      <span className={fields.label}>尺寸标注 · {audit.dimensions} 项</span>
      <Tag tone={audit.anomalies ? 'danger' : 'neutral'}>异常 {audit.anomalies}</Tag>
    </div>
    <div className={fields.head}>
      <span className={fields.label}>文件规范</span>
      <Tag tone={audit.errors ? 'danger' : 'neutral'}>错误 {audit.errors}</Tag>
      <Tag tone={audit.warnings ? 'warning' : 'neutral'}>警告 {audit.warnings}</Tag>
    </div>
    {audit.candidates !== null && <div className={fields.head}>
      <span className={fields.label}>检验气泡候选 · {audit.candidates} 个</span>
      {audit.conflicts > 0 && <Tag tone="danger">冲突 {audit.conflicts}</Tag>}
      {audit.review > 0 && <Tag tone="warning">待核对 {audit.review}</Tag>}
    </div>}
    {audit.duplicates > 0 && <span className={fields.hint}>已合并 {audit.duplicates} 条重复候选。</span>}
    {audit.conflicts > 0 && <p className={fields.invalid} role="alert">标注与几何值冲突，生成检验表前请核对原图。</p>}
  </>
}

type Props = { audit: DrawingAudit; rows: AuditIssue[]; firstPage: boolean; filtered: boolean; labels: typeof zh }

/** Display local findings independently of the availability of the kernel report. */
export function AuditFindings({ audit, rows, firstPage, filtered, labels }: Props) {
  if (!audit.completed && !audit.localOnly) {
    return <p role="alert" className={fields.invalid}>审图未完成。请检查本机内核和网络后重新审图。</p>
  }
  const localHint = audit.missingReadback ? labels.missingHint : labels.localHint
  const summary = firstPage && <div className={fields.field}>
    {audit.localOnly ? <span>{localHint}</span> : <KernelSummary audit={audit} />}
    {audit.notes.map(note => <span key={note} className={fields.hint}>{note}</span>)}
  </div>
  return <>
    {!filtered && summary}
    {!audit.localOnly && audit.partial && <p className={fields.invalid} role="alert">审图结果不完整，请结合原图复核。</p>}
    {!audit.localOnly && !audit.partial && !audit.errors && !audit.warnings && !audit.anomalies &&
      !audit.issues.length && !audit.notes.length &&
      <p className={fields.hint}>本次检查未发现异常，加工前仍需工程复核。</p>}
    <div aria-live="polite">
      {rows.map((item, i) => <Issue key={i} item={item} labels={labels} />)}
    </div>
    {filtered && summary}
  </>
}
