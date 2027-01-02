import { createContext, useContext } from 'react'

type Workbench = { active: boolean; activate: () => void; attachDrawing: () => void }

export const WorkbenchContext = createContext<Workbench | undefined>(undefined)

export function useCadWorkbench() {
  return useContext(WorkbenchContext)
}
