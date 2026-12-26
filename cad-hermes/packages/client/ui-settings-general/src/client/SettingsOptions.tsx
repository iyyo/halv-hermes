import { useState } from 'react'
import type { SettingsRootComponentProps, SettingsSectionRow } from './shell-contract.ts'
import css from './SettingsRoot.module.css'

interface OptionsProps {
  cad: boolean
  rows: readonly SettingsSectionRow[]
  active: string | undefined
  onClose: () => void
  renderFactorySlot: SettingsRootComponentProps['renderFactorySlot']
}

/** Retain only the two remote CAD views, and only until the settings dialog closes. */
export function SettingsOptions({ cad, rows, active, onClose, renderFactorySlot }: OptionsProps) {
  const [visited, setVisited] = useState<string[]>([])
  if (cad && (active === 'cad-account' || active === 'models') && !visited.includes(active)) {
    setVisited([...visited, active])
  }

  return rows.map(({ id }) => {
    const hidden = id !== active
    if (hidden && !visited.includes(id)) return null
    return <div key={id} className={css.options} hidden={hidden} inert={hidden}>
      {renderFactorySlot('settings.section.view', { id, close: onClose })}
    </div>
  })
}
