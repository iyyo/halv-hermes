/** A layout is edited for exactly one part revision, operation and numbering mode. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { balloonCandidates, balloonScopeItems } from '../cad-balloon-candidates.ts'
import { layoutBalloons } from '../cad-balloon-layout.ts'
import {
  balloonLine, balloonPlan, balloonPlans, balloonSource, type BalloonLine, type BalloonMode, type BalloonPlan,
  type BalloonPlans, type BalloonPoint, type BalloonSource,
} from '../cad-balloon-contract.ts'
import type { LocalCadApi } from './cad-attachments.ts'
import { drawingFailure } from './cad-drawing-failure.ts'

export type BalloonSession = { api: LocalCadApi; sessionId: string; jobId: string }

type ScopeEdit = { itemIds: string[] | undefined; initialOrder: string[] | undefined; marks: BalloonLine[] }

function inheritedItems(source: BalloonSource, parent?: BalloonPlan) {
  if (!parent?.itemIds) return
  const selected = new Set(parent.itemIds)
  return balloonScopeItems(source.sheet).map(item => item.id).filter(id => selected.has(id))
}

function prepare(source: BalloonSource, mode: BalloonMode, plans?: BalloonPlans, edit?: ScopeEdit) {
  const current = plans?.current
  const parent = plans?.parent ?? undefined
  const prior = current?.revision ? current : parent
  const saved = current?.revision ? current.itemIds : inheritedItems(source, parent)
  const itemIds = edit ? edit.itemIds : saved
  const { candidates, retired, issues } = itemIds?.length === 0
    ? { candidates: [], retired: [], issues: ['上版所选特性已全部移除，请重新选择检验范围。'] }
    : balloonCandidates(source, mode, prior, itemIds, edit?.initialOrder)
  if (parent && current?.revision) {
    // Positions and numbers belong to the selected revision, comparison belongs to its parent.
    const delta = balloonCandidates(source, mode, parent, itemIds)
    const changes = new Map(delta.candidates.map(row => [row.key, row.change]))
    for (const row of candidates) row.change = changes.get(row.key) ?? 'new'
  }
  const existing = prior?.rows ?? []
  // 每次从已存修订分配原号。编辑中的位置只参与排布，移出范围的号仍冻结原坐标。
  const marks = layoutBalloons(source.scene, candidates, edit ? [...existing, ...edit.marks] : existing, !current?.revision)
  return {
    source, mode, current, candidates, retired, issues, marks, parentUnavailable: plans?.parentUnavailable,
    ...itemIds && { itemIds },
    ...edit?.initialOrder && { initialOrder: edit.initialOrder },
    ...parent && { parent },
    ...source.parentId && plans && { hasParentPlan: Boolean(parent) },
  }
}

export type BalloonDraft = ReturnType<typeof prepare>
type Failure = { message: string; retry: 'save' | 'reload' | { mode: BalloonMode; operation: string } }

function samePoint(left: BalloonPoint | null | undefined, right: BalloonPoint | null | undefined) {
  return left?.[0] === right?.[0] && left?.[1] === right?.[1]
}

function hasFilledCenters({ current, marks }: BalloonDraft) {
  if (!current?.revision) return false
  // 报告读取已保存的圆心，重读时自动补上的位置需要先保存。
  const missing = new Set(current.rows.filter(row => !row.retired && row.center === null).map(row => row.key))
  return marks.some(mark => mark.center !== null && missing.has(mark.key))
}

function rowsOf(draft: BalloonDraft) {
  return [...draft.marks.map(({ key, number, signature, locked, center, retired }) =>
    ({ key, number, signature, center, locked, retired })), ...draft.retired.map(row => balloonLine.parse(row))]
}

function checkPlan(plan: BalloonPlan, jobId: string | null, mode: BalloonMode, operation: string) {
  if (plan.jobId !== jobId || plan.operation !== operation || plan.mode !== mode) throw new Error('工序、图版或编号方式已变化，请重新读取。')
}

/**
 * @param session Active conversation, version and IPC bridge.
 * @param open Keep requests scoped to the visible editor.
 * @returns Validated geometry, layout edits, draft persistence and retry actions.
 */
export function useBalloonDraft({ api, sessionId, jobId }: BalloonSession, open: boolean) {
  const [draft, setDraft] = useState<BalloonDraft>()
  const [error, setError] = useState<Failure>()
  const clearError = useCallback(() => { setError(undefined) }, [])
  const [busy, setBusy] = useState('')
  const [dirty, setDirty] = useState(false)
  const token = useRef(0)
  const request = useRef<string | undefined>(undefined)
  const saving = useRef(false)
  const load = useCallback(async (source?: BalloonSource, mode: BalloonMode = 'group', operation = '') => {
    if (saving.current) return
    const id = ++token.current
    setBusy(source ? '正在读取气泡草稿' : '正在读取图纸特性')
    setError(undefined)
    try {
      if (!source) {
        const result = await api.cadDrawing({ action: 'balloon-source', sessionId, jobId })
        if (id !== token.current) return
        source = balloonSource.parse(result)
        if (source.sheet.versionId !== jobId) throw new Error('图纸版次不匹配，请重新打开。')
      }
      let plans: BalloonPlans | undefined
      if (operation) {
        const result = await api.cadDrawing({ action: 'balloon-read', sessionId, jobId, mode, operation })
        if (id !== token.current) return
        plans = balloonPlans.parse(result)
        checkPlan(plans.current, jobId, mode, operation)
        if (plans.parent) checkPlan(plans.parent, source.parentId, mode, operation)
      }
      const loaded = prepare(source, mode, plans)
      setDraft(loaded)
      setDirty(hasFilledCenters(loaded))
      request.current = undefined
    } catch (cause) {
      if (id === token.current) setError({
        message: drawingFailure(cause, '无法读取气泡图，请核对本版 DWG 和图纸特性清单后重试。'),
        retry: { mode, operation },
      })
    } finally {
      if (id === token.current) setBusy('')
    }
  }, [api, jobId, sessionId])
  useEffect(() => {
    if (!open) return
    setDraft(undefined)
    setDirty(false)
    void load()
    return () => { token.current++ }
  }, [open, load])
  const apply = useCallback((rows: BalloonLine[], reflow: boolean) => {
    if (!draft?.current || busy) return
    // 移动一颗气泡也可能影响其他引线。完整复核后仅复用结果相同的行，避免整图重绘。
    const reviewed = layoutBalloons(draft.source.scene, draft.candidates, rows, reflow)
    const marks = reviewed.map((mark, index) => {
      const previous = draft.marks[index]
      if (previous?.key === mark.key && previous.number === mark.number && previous.signature === mark.signature &&
          previous.retired === mark.retired && previous.locked === mark.locked && previous.issue === mark.issue &&
          samePoint(previous.center, mark.center) && samePoint(previous.leader, mark.leader)) return previous
      return mark
    })
    setDraft({ ...draft, marks })
    setError(undefined)
    setDirty(true)
    request.current = undefined
  }, [draft, busy])
  const place = useCallback((key: string, center: BalloonPoint, locked: boolean) => {
    if (draft) apply(draft.marks.map(row => row.key === key ? { ...row, center, locked } : row), false)
  }, [draft, apply])
  const arrange = useCallback(() => {
    if (draft) apply(draft.marks, true)
  }, [draft, apply])
  const selectItems = useCallback((itemIds: string[] | undefined, initialOrder?: string[]) => {
    if (!draft?.current || busy || saving.current) return
    if (JSON.stringify(itemIds) === JSON.stringify(draft.itemIds) &&
        JSON.stringify(initialOrder) === JSON.stringify(draft.initialOrder)) return
    const { source, mode, current, parent, parentUnavailable, marks } = draft
    setDraft(prepare(source, mode, { current, parent: parent ?? null, parentUnavailable }, { itemIds, initialOrder, marks }))
    setError(undefined)
    setDirty(true)
    request.current = undefined
  }, [draft, busy])
  const save = useCallback(async () => {
    if (!draft?.current || busy || saving.current) return
    const { current } = draft
    saving.current = true
    const id = ++token.current
    setBusy('正在保存气泡草稿')
    setError(undefined)
    try {
      const rows = rowsOf(draft)
      request.current ??= randomUUID()
      const { itemIds, initialOrder } = draft
      const response = await api.cadDrawing({
        ...current, itemIds, rows, action: 'balloon-save', requestId: request.current, sessionId,
        ...initialOrder && { initialOrder },
      })
      if (id !== token.current) return
      const plan = balloonPlan.parse(response)
      checkPlan(plan, jobId, current.mode, current.operation)
      if (plan.revision !== current.revision + 1 || JSON.stringify(plan.itemIds) !== JSON.stringify(itemIds) ||
          JSON.stringify(plan.rows) !== JSON.stringify(rows)) {
        throw new Error('保存回执与本次气泡布局不符，请重新读取。')
      }
      request.current = undefined
      setDraft(prepare(draft.source, current.mode, { current: plan, parent: draft.parent ?? null,
        parentUnavailable: draft.parentUnavailable }))
      setDirty(false)
    } catch (cause) {
      if (id !== token.current) return
      const message = drawingFailure(cause, '保存失败，请核对连接后重试。')
      setError({ message, retry: /重新读取|版本冲突|修订冲突/u.test(message) ? 'reload' : 'save' })
    } finally {
      saving.current = false
      if (id === token.current) setBusy('')
    }
  }, [api, jobId, sessionId, draft, busy])
  return { draft, error, clearError, busy, dirty, load, place, arrange, selectItems, save }
}
