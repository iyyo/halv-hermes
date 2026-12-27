import { dialog, type BrowserWindow } from 'electron'
import type { CadPicker } from './maiyulao-cad.ts'

export function maiyulaoPicker(owner: () => BrowserWindow | undefined): CadPicker {
  return async (title, multiple, extensions) => {
    const window = owner()
    if (!window || window.isDestroyed()) return []
    const result = await dialog.showOpenDialog(window, {
      title, properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: 'CAD 图纸与参考文件', extensions }],
    })
    return result.canceled ? [] : result.filePaths
  }
}
