/** A single optional example image for the active flange feedback dialog. */
import { useCallback, useLayoutEffect, useRef, useState, type ClipboardEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { ImagePreview } from '@deepseek-ai/dsh-client-ui-primitives/src/client/ImagePreview.tsx'
import { PathLabel } from '@deepseek-ai/dsh-client-ui-primitives/src/client/PathLabel.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { feedbackAttachment, type FeedbackAttachment } from '../cad-feedback-contract.ts'
import type { FlangeRegionState } from './cad-flange-region-state.ts'

const zh = {
  add: '选择截图', replace: '更换截图', remove: '移除截图', hint: '也可粘贴一张 PNG / JPEG，≤ 1 MiB',
  loading: '读取中', cancelRead: '取消读取', previewFailed: '预览失败',
  single: '每次只能添加一张截图。', format: '请选择 1 MiB 以内的 PNG 或 JPEG 图片。',
  name: '文件名须为 1～100 个字符，不能包含路径或特殊符号。',
  invalid: '无法读取图片，请检查文件或换一张截图。', size: '图片宽高均不能超过 4096 像素。',
  read: '无法读取本地草稿，请检查存储权限和草稿内容。',
  save: '草稿未写入本地，仅在当前工作区保留。请检查存储空间和权限。',
  clear: '未能清除本地草稿，重新打开时可能仍会显示。',
}
const en: typeof zh = {
  add: 'Choose image', replace: 'Replace image', remove: 'Remove image', hint: 'Or paste a PNG or JPEG up to 1 MiB',
  loading: 'Reading', cancelRead: 'Cancel reading', previewFailed: 'Preview failed',
  single: 'Add one image at a time.', format: 'Choose a PNG or JPEG up to 1 MiB.',
  name: 'Use a filename of 1–100 characters without paths or special symbols.',
  invalid: 'Could not read this image. Check the file or choose another.', size: 'Use an image up to 4096 × 4096 pixels.',
  read: 'Could not load the draft. Check storage permissions and the saved data.',
  save: 'Draft kept only in this workspace. Check local storage space and permissions.',
  clear: 'Could not clear the local draft. It may reappear when you reopen the workspace.',
}

function attachmentCopy() {
  const lang = document.documentElement.lang
  return !lang || lang.startsWith('zh') ? zh : en
}

function imageSource(image: FeedbackAttachment) {
  return 'data:' + image.mime + ';base64,' + image.base64
}

function readBase64(reader: FileReader, file: File) {
  return new Promise<string>((resolve, reject) => {
    reader.onerror = reader.onabort = () => {
      reject(new Error('Could not read the feedback image', { cause: reader.error }))
    }
    reader.onload = () => {
      const url = reader.result
      if (typeof url === 'string') resolve(url.slice(url.indexOf(',') + 1))
      else reject(new Error('Expected an image data URL'))
    }
    reader.readAsDataURL(file)
  })
}

type Status = 'loading' | 'single' | 'format' | 'name' | 'invalid' | 'size'

/**
 * @param region Form and storage state for the current drawing and hole.
 * @returns Picker bindings scoped to one opening of the feedback dialog.
 */
export function useFlangeAttachment({ locked, draft, edit, storageError }: FlangeRegionState) {
  const copy = attachmentCopy()
  const [status, setStatus] = useState<Status>()
  const active = useRef<FileReader | null>(null)
  const disabled = !locked || Boolean(draft?.sending || draft?.ticket)
  function cancel() {
    const reader = active.current
    active.current = null
    reader?.abort()
  }
  useLayoutEffect(() => {
    setStatus(undefined)
    return cancel
  }, [locked, disabled])

  async function choose(files: File[]) {
    if (disabled || !files.length) return
    cancel()
    const [file] = files
    if (files.length !== 1 || !file) {
      setStatus('single')
      return
    }
    if (!file.size || file.size > 1024 * 1024 || !['image/png', 'image/jpeg'].includes(file.type)) {
      setStatus('format')
      return
    }
    const reader = new FileReader()
    active.current = reader
    setStatus('loading')
    try {
      const base64 = await readBase64(reader, file)
      if (active.current !== reader) return
      const parsed = feedbackAttachment.safeParse({ name: file.name, mime: file.type, base64 })
      if (!parsed.success) {
        setStatus(parsed.error.issues.some(issue => issue.path[0] === 'name') ? 'name' : 'invalid')
        return
      }
      const image = new Image()
      image.src = imageSource(parsed.data)
      await image.decode()
      if (active.current !== reader) return
      if (!image.naturalWidth || !image.naturalHeight) {
        setStatus('invalid')
        return
      }
      if (image.naturalWidth > 4096 || image.naturalHeight > 4096) {
        setStatus('size')
        return
      }
      edit({ attachment: parsed.data })
      setStatus(undefined)
    } catch {
      if (active.current === reader) setStatus('invalid')
    } finally {
      if (active.current === reader) active.current = null
    }
  }
  function onPaste(event: ClipboardEvent) {
    const data = event.nativeEvent.clipboardData
    if (disabled || !data) return
    const files = data.files.length ? Array.from(data.files) : Array.from(data.items)
      .filter(item => item.kind === 'file').map(item => item.getAsFile())
    if (!files.length) return
    event.preventDefault()
    event.stopPropagation()
    if (files.every(file => file !== null)) void choose(files)
    else {
      cancel()
      setStatus('invalid')
    }
  }
  function cancelRead() {
    cancel()
    setStatus(undefined)
  }
  function remove() {
    cancelRead()
    edit({ attachment: undefined })
  }
  return {
    reading: status === 'loading', onPaste, storageMessage: storageError && copy[storageError],
    picker: { copy, choose, cancelRead, remove, disabled, image: draft?.attachment, status },
  }
}

type PickerProps = ReturnType<typeof useFlangeAttachment>['picker']

/**
 * @param props Validated image from a draft or a submitted ticket.
 * @returns The filename and a contained, read-only preview.
 */
export function FlangeScreenshot({ image }: { image: FeedbackAttachment }) {
  const copy = attachmentCopy()
  return <>
    <PathLabel path={image.name} />
    <ImagePreview src={imageSource(image)} alt={image.name} loadingLabel={copy.loading} failedLabel={copy.previewFailed} />
  </>
}

/**
 * @param props Controls and validated preview for the active report.
 * @returns File selection, read status and removal actions.
 */
export function FlangeAttachment({ copy, choose, cancelRead, remove, disabled, image, status }: PickerProps) {
  const input = useRef<HTMLInputElement>(null)
  const openPicker = useCallback(() => { input.current?.click() }, [])
  const label = image ? copy.replace : copy.add
  return <div className={fields.field}>
    <input hidden ref={input} type="file" accept="image/png,image/jpeg" disabled={disabled} aria-label={label}
      onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        void choose(files)
      }} />
    <div className={fields.head}>
      <Button size="sm" variant="outline" disabled={disabled} onClick={openPicker}>{label}</Button>
      {status === 'loading' ? <>
        <Button size="sm" disabled={disabled} onClick={cancelRead}>{copy.cancelRead}</Button>
        <span className={fields.head} role="status"><StateDot state="ongoing" />{copy.loading}</span>
      </> : image && <Button size="sm" disabled={disabled} onClick={remove}>{copy.remove}</Button>}
      {!image && status !== 'loading' && <span className={fields.hint}>{copy.hint}</span>}
    </div>
    {status && status !== 'loading' && <p className={fields.invalid} role="alert">{copy[status]}</p>}
    {image && <FlangeScreenshot image={image} />}
  </div>
}
