/** Reusable user contents inside a caller-owned message row. */
import { Fragment, useCallback } from 'react'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import { fileExtension, FileTypeIcon, fileSizeText, JsonBlock, UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UserContentAttachment } from '../contract/slots.ts'
import css from './MessageItem.module.css'

const EMPTY_LABELS: readonly string[] = []

function numberedFileNames(attachments: readonly UserContentAttachment[]) {
  const filesByName = Map.groupBy(attachments, item => item.type === 'file' ? item.file.name : undefined)
  return attachments.map((item, index) => {
    if (item.type !== 'file') return undefined
    const { name } = item.file
    if (!name || (filesByName.get(name)?.length ?? 0) < 2) return undefined
    return `[${String(index + 1)}] ${name}`
  })
}

/**
 * Render prepared text, ordered attachments, and references without message chrome.
 * The caller owns row identity, pending/echo state, time, and message actions.
 * @param props - prepared content, facts, authorized image loader, and framework Factory/locale seats.
 * @returns the content stack using the existing user-message layout.
 */
export function UserContent({ content, loadImage, facts, interactive = false, ellipsis = false, renderSlot, renderFactorySlot, t }:
FactoryComponentPropsOf<'conversation.chat.user.content'>) {
  const { text, attachments, extraBlocks, referenceLabels = EMPTY_LABELS } = content
  const compactImages = attachments.length > 1
  const FileCard = '__HALV_CAD_DESKTOP__' in globalThis && interactive ? 'button' : 'span'
  const names = compactImages ? numberedFileNames(attachments) : []
  const truncated = useCallback((total: number): string => t('json.truncated', { total }), [t])
  const showBubble = text !== '' || extraBlocks.length > 0
  return (
    <div className={css.userStack}>
      {attachments.length > 0 && (
        <div className={css.attachmentRow} data-message-attachments>
          {attachments.map((attachment, index) => attachment.type === 'image'
            ? (
              <Fragment key={`image:${index}`}>
                {renderSlot('conversation.chat.user.images', {
                  images: [attachment.image], loadImage, align: 'end', compact: compactImages,
                })}
              </Fragment>
            )
            : (
              <FileCard key={`file:${index}`} className={css.fileCard} title={names[index] ?? attachment.file.name}
                type={FileCard === 'button' ? 'button' : undefined}
                data-cad-name={FileCard === 'button' ? attachment.file.name : undefined}
                data-cad-index={FileCard === 'button' ? index : undefined}
                data-cad-upload={FileCard === 'button' ? attachment.file.attachmentId : undefined}>
                <FileTypeIcon path={attachment.file.name} className={css.fileIcon} />
                <span className={css.fileContent}>
                  <span className={css.fileName}>{names[index] ?? attachment.file.name}</span>
                  <span className={css.fileMeta}>
                    {[fileExtension(attachment.file.name).toUpperCase().slice(0, 8), fileSizeText(attachment.file.bytes)]
                      .filter(Boolean).join(' ')}
                  </span>
                </span>
              </FileCard>
            ))}
        </div>
      )}
      {showBubble && <UserMessageBubble data-message-bubble="" data-text-interaction-source="">
        {renderFactorySlot('conversation.user.text', { text, facts, interactive, ellipsis })}
        {extraBlocks.map((block, index) => (
          <JsonBlock key={index} label={t('message.extraBlock')} payload={block} truncatedLabel={truncated} />
        ))}
      </UserMessageBubble>}
      {referenceLabels.length > 0 && (
        <div className={css.referenceSummary}>
          {t('message.referenceSummary', { labels: referenceLabels.join(t('message.referenceSeparator')) })}
        </div>
      )}
    </div>
  )
}
