import { useEffect, useRef, useState } from 'react'
import { ComposerMenuTrigger, IconSkillOutlineMedium, IconSkillOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { HISTORY_MERGE_TAG, type LexicalEditor } from 'lexical'
import { $composerLayout, detectOffsetOfClipboardOffset } from '../input/editor/projection.ts'
import { SkillChipNode } from '../input/editor/skill-chip.tsx'
import { $replaceDetectSpanWithNodes } from '../input/editor/span-map.ts'

type Skill = { skillId: string; name: string; enabled: boolean; aliases?: string[]; error?: string }
const status = (text: string): MenuEntry[] => [{ type: 'label', id: 'status', text }]

export function skillTokens(draft: string) {
  return Array.from(draft.matchAll(/(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g), match => {
    const start = match.index + match[1]!.length
    const end = match.index + match[0].length
    return { id: match[2]!, start, end: end + (draft[end] === ' ' ? 1 : 0) }
  })
}

export function ComposerSkills({ disabled, draft, editor, onToggle }: {
  readonly disabled: boolean
  readonly draft: string
  readonly editor: LexicalEditor | null
  readonly onToggle: (id: string) => void
}) {
  const desktop = (window as Window & { dshDesktop?: { cadDrawing(request: unknown): Promise<unknown> } }).dshDesktop
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<MenuEntry[]>([])
  const [skills, setSkills] = useState<Skill[]>([])
  const requestId = useRef(0)
  const active = '__HALV_CAD_DESKTOP__' in window && desktop !== undefined
  const hasTokens = skillTokens(draft).length > 0
  useEffect(() => {
    if (!active) return
    const reset = () => {
      requestId.current++
      setOpen(false)
      setSkills([])
    }
    window.addEventListener('halv:skills-changed', reset)
    return () => window.removeEventListener('halv:skills-changed', reset)
  }, [active])
  useEffect(() => {
    if (!active || !desktop || !hasTokens) return
    const initialRequest = requestId.current
    let disposed = false
    void desktop.cadDrawing({ action: 'skill-list' }).then(value => {
      if (!disposed && requestId.current === initialRequest && Array.isArray(value)) setSkills(value)
    }).catch(() => {})
    return () => { disposed = true }
  }, [active, desktop, editor, hasTokens])

  useEffect(() => {
    if (!active || !editor || !hasTokens || skills.length === 0) return
    const byId = new Map<string, Skill>()
    for (const skill of skills) {
      if (!skill.enabled || skill.error) continue
      byId.set(skill.skillId, skill)
      for (const alias of skill.aliases ?? []) byId.set(alias, skill)
    }
    editor.update(() => {
      const layout = $composerLayout()
      for (const token of skillTokens(layout.clipboardText).reverse()) {
        const skill = byId.get(token.id)
        const segment = layout.segments.find(segment => segment.clipboardStart <= token.start
          && token.start < segment.clipboardStart + segment.clipboardLength)
        if (!skill || segment?.kind !== 'text') continue
        const start = detectOffsetOfClipboardOffset(layout, token.start)
        const end = detectOffsetOfClipboardOffset(layout, token.start + token.id.length + 1)
        $replaceDetectSpanWithNodes({ start, end }, [new SkillChipNode(skill.skillId, skill.name)])
      }
    }, { tag: HISTORY_MERGE_TAG })
  }, [active, draft, editor, hasTokens, skills])

  if (!active || !desktop) return null
  const selectedIds = new Set(skillTokens(draft).map(token => token.id))

  function close() {
    requestId.current++
    setOpen(false)
  }

  return <Menu open={open} items={items} selectedIds={[...selectedIds]} selection="fill" side="top" portal onClose={close}
    onSelect={id => { close(); onToggle(id) }}
    anchor={<ComposerMenuTrigger label="技能" aria-label="技能" icon={<IconSkillOutlineMedium />} open={open} disabled={disabled}
      onClick={() => {
        if (open) { close(); return }
        const id = ++requestId.current
        setOpen(true)
        setItems(status('正在读取技能…'))
        void desktop.cadDrawing({ action: 'skill-list' }).then(value => {
          if (requestId.current !== id) return
          const skills: Skill[] = Array.isArray(value) ? value.filter(item => item.enabled && !item.error) : []
          setSkills(value as Skill[])
          setItems(skills.length ? skills.map(skill => ({
            id: skill.skillId, label: skill.name, icon: <IconSkillOutlineRegular />,
          })) : status('请先在侧栏「技能」中启用'))
        }).catch(() => { if (requestId.current === id) setItems(status('无法读取技能')) })
      }} />}
  />
}
