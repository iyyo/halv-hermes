import { useCallback, useEffect, useId, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives/src/client/SegmentedTabs.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { inspectionSheet, type InspectionItem, type InspectionPosition, type InspectionSheet } from '../cad-inspection-contract.ts'
import { InspectionFields } from './cad-inspection-fields.tsx'
import type { LocalCadApi } from './cad-attachments.ts'
import { drawingFailure } from './cad-drawing-failure.ts'

type Selection = {
  api: LocalCadApi
  sessionId: string
  jobId: string
  drawingId: string
  part: InspectionSheet['part']
}

type Props = Selection & {
  selected: string | undefined
  onItem: (id: string | undefined) => void
  holeId: string
  onHole: (id: string) => void
  onFeature: (featureId: string | undefined) => void
}

/** Fetch only while inspecting. A closed panel cannot accept an earlier version's response. */
export function useInspection({ api, sessionId, jobId, drawingId, part }: Selection) {
  const [sheet, setSheet] = useState<InspectionSheet>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => {
    setError(undefined)
    setAttempt(value => value + 1)
  }, [])
  useEffect(() => {
    let active = true
    void api.cadDrawing({ action: 'inspection-read', sessionId, jobId }).then((response) => {
      if (!active) return
      const result = inspectionSheet.safeParse(response)
      if (!result.success || result.data.part !== part ||
          result.data.versionId !== jobId || result.data.drawingId !== drawingId) {
        throw new Error('检验清单与所选图版不匹配，请重新读取。')
      }
      setSheet(result.data)
    }).catch((cause: unknown) => {
      if (active) setError(drawingFailure(cause, '无法读取检验特性，请核对图纸和清单文件。'))
    })
    return () => { active = false }
  }, [api, sessionId, jobId, drawingId, part, attempt])
  if (error) return { notice: <div className={fields.field}>
    <p className={fields.invalid} role="alert">{error}</p>
    <Button size="sm" variant="outline" onClick={retry}>重新读取</Button>
  </div> }
  if (!sheet || sheet.versionId !== jobId || sheet.drawingId !== drawingId) {
    return { notice: <div className={fields.head} role="status"><StateDot state="ongoing" />正在读取检验特性</div> }
  }
  return { sheet }
}

function FlangeTargets(props: Props) {
  const { holeId, onHole, onFeature, selected, onItem } = props
  const { sheet, notice } = useInspection(props)
  const items = sheet?.characteristics
  const prefix = /^g[1-9]\d{0,5}-/u.exec(holeId)?.[0] ?? ''
  const item = items?.find(row => row.id === selected) ??
    items?.find(row => row.dimensionId === prefix + 'hole-dimension') ?? items?.[0]
  const position = item?.positions.find(row => row.holeId === holeId) ?? item?.positions[0]
  const featureId = item && /(?:pitch|taper-other|blind-depth|blind-tip-depth|flatness|position)-dimension$/u.test(item.dimensionId)
    ? item.dimensionId.slice(0, -'-dimension'.length) : item?.featureId
  useEffect(() => () => { onItem(undefined) }, [onItem])
  useEffect(() => {
    onFeature(featureId)
    return () => { onFeature(undefined) }
  }, [featureId, onFeature])
  const selectPosition = useCallback((id: string) => {
    const next = item?.positions.find(row => row.id === id)
    if (next?.holeId) onHole(next.holeId)
  }, [item, onHole])
  const selectItem = useCallback((id: string) => {
    const next = items?.find(row => row.id === id)
    const group = /^(g[1-9]\d{0,5}-)?(?:holes|counterbores|countersinks)$/u.exec(next?.featureId ?? '')
    const target = group && !next?.positions[0]?.holeId
      ? items?.find(row => row.dimensionId === (group[1] ?? '') + 'hole-dimension')
      : next
    const first = target?.positions[0]?.holeId
    if (first && !target.positions.some(point => point.holeId === holeId)) onHole(first)
    onItem(id)
  }, [items, holeId, onHole, onItem])
  const onAdvance = useCallback((row: InspectionItem, point: InspectionPosition) => {
    if (!point.holeId) {
      selectItem(row.id)
      return
    }
    onHole(point.holeId)
    onItem(row.id)
  }, [onHole, onItem, selectItem])
  if (!sheet || !item) return notice
  return <InspectionFields sheet={sheet} item={item} position={position} onItem={selectItem} onPosition={selectPosition}
    measurement={{ api: props.api, sessionId: props.sessionId, onAdvance }} />
}

/** Keep the flange drawing accessible while browsing its inspection targets. */
export function InspectionPanel({ children, ...props }: Props & { children: ReactNode }) {
  const id = useId()
  const [tab, setTab] = useState<'parameters' | 'inspection'>('parameters')
  const tabs = [
    { value: 'parameters', label: '图纸参数', id: id + '-params', panelId: id + '-params-panel' },
    { value: 'inspection', label: '检验特性', id: id + '-check', panelId: id + '-check-panel' },
  ] as const
  return <div className={fields.field}>
    <SegmentedTabs label="法兰详情" items={tabs} value={tab} onChange={setTab} size="sm" />
    <div role="tabpanel" id={tabs[0].panelId} aria-labelledby={tabs[0].id} hidden={tab !== 'parameters'}>
      {tab === 'parameters' && children}
    </div>
    <div role="tabpanel" id={tabs[1].panelId} aria-labelledby={tabs[1].id} hidden={tab !== 'inspection'}>
      {tab === 'inspection' && <FlangeTargets key={props.jobId} {...props} />}
    </div>
  </div>
}
