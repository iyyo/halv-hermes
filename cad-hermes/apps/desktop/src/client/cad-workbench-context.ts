import { createContext, useContext } from 'react'

type Workbench = { open: boolean; activate: () => void; attachDrawing: () => void }

export const WorkbenchContext = createContext<Workbench | undefined>(undefined)

export function useCadWorkbench() {
  return useContext(WorkbenchContext)
}
