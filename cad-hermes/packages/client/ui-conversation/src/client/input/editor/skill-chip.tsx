import { $createTextNode, $getNodeByKey, $isTextNode, DecoratorNode, type LexicalEditor, type NodeKey, type SerializedLexicalNode } from 'lexical'
import { IconCloseOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { JSX } from 'react'
import css from './skill-chip.module.css'

export class SkillChipNode extends DecoratorNode<JSX.Element> {
  constructor(readonly skillId: string, readonly label: string, key?: NodeKey) {
    super(key)
  }

  static override getType(): string { return 'composer-skill' }
  static override clone(node: SkillChipNode): SkillChipNode {
    return new SkillChipNode(node.skillId, node.label, node.getKey())
  }
  static override importJSON(json: SerializedLexicalNode & Record<string, unknown>) {
    return typeof json.skillId === 'string' && typeof json.label === 'string'
      ? new SkillChipNode(json.skillId, json.label)
      : $createTextNode('')
  }
  override exportJSON() {
    return { ...super.exportJSON(), skillId: this.skillId, label: this.label }
  }
  override createDOM(): HTMLElement {
    const element = document.createElement('span')
    element.contentEditable = 'false'
    return element
  }
  override updateDOM(): boolean { return false }
  override isInline(): boolean { return true }
  override isKeyboardSelectable(): boolean { return false }
  override getTextContent(): string { return '/' + this.skillId }
  override decorate(editor: LexicalEditor): JSX.Element {
    const key = this.getKey()
    return <span data-composer-skill>
      <Tag tone="neutral" className={css.chip}>
        {this.label}
        <button type="button" aria-label={`移除技能 ${this.label}`}
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            if (!editor.isEditable()) return
            editor.update(() => {
              const chip = $getNodeByKey(key)
              const next = chip?.getNextSibling()
              if ($isTextNode(next) && next.getTextContent().startsWith(' ')) next.spliceText(0, 1, '')
              chip?.remove()
            })
          }}><IconCloseOutlineRegular size={12} /></button>
      </Tag>
    </span>
  }
}
