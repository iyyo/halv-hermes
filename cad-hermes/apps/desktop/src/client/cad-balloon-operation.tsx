/** 工序和装夹共用一个草稿名称，只有末尾的规范装夹后缀可单独编辑。 */
import { useCallback, type ChangeEvent, type SyntheticEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'

const maxLength = 64
const setupSuffix = /（第[1-9]\d?次装夹）$/u
const setups = [
  { value: '', label: '不分装夹' },
  ...Array.from({ length: 99 }, (_, index) => {
    const label = '第' + String(index + 1) + '次装夹'
    return { value: '（' + label + '）', label }
  }),
]

type Props = {
  value: string
  onChange: (value: string) => void
  loaded: string | undefined
  disabled: boolean
  onSubmit: () => void
  onCancel: () => void
}

/**
 * @param props 当前输入与已载入的完整工序名，载入和撤销由工作区处理。
 * @returns 可直接按回车载入的工序表单。
 */
export function BalloonOperation({ value, onChange, loaded, disabled, onSubmit, onCancel }: Props) {
  const match = setupSuffix.exec(value.trimEnd())
  const suffix = match?.[0] ?? ''
  const name = value.slice(0, match?.index)
  const base = name.trim()
  const choices = setups.filter(option => !option.value || option.value === suffix || base.length + option.value.length <= maxLength)
  const changed = loaded !== value.trim()
  const tooLong = value.trim().length > maxLength
  const blocked = disabled || !base || tooLong
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const next = event.currentTarget.value
    onChange(setupSuffix.test(next.trimEnd()) ? next : next + suffix)
  }, [onChange, suffix])
  const changeSetup = useCallback((next: string) => {
    onChange(base + next)
  }, [base, onChange])
  const submit = useCallback((event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!blocked) onSubmit()
  }, [blocked, onSubmit])

  return <form className={fields.field} onSubmit={submit}>
    <Input aria-label="工序" placeholder="输入工序" autoComplete="off" value={name}
      maxLength={maxLength - suffix.length} disabled={disabled} onChange={changeName} />
    <div className={fields.head}>
      <div className={fields.label}>
        <DesktopSettingsSelect label="装夹次序" choices={choices} value={suffix}
          disabled={disabled || choices.length === 1} onChange={changeSetup} />
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={blocked}>
        {changed ? '载入工序' : '重新读取'}
      </Button>
    </div>
    {tooLong && <span className={fields.invalid} role="alert">工序名含装夹最多 64 个字符</span>}
    {!tooLong && choices.length < setups.length &&
      <span className={fields.hint}>工序名含装夹最多 64 个字符，缩短名称可选更多装夹次序。</span>}
    {loaded === undefined && <span className={fields.hint}>载入工序后可调整气泡、保存草稿和录入实测。</span>}
    {loaded !== undefined && changed &&
      <Button type="button" size="sm" disabled={disabled} onClick={onCancel}>取消切换工序</Button>}
  </form>
}
