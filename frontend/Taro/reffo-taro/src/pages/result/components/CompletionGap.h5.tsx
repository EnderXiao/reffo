import {useId, useRef} from 'react'
import {normalizeGapValue, renderCompletionHint, renderInlineCompletionHint, type GapField} from '@/shared/resume-completion'
import type {ResumeCompletionEditor} from '../model/useResumeCompletionEditor'
import {ResumeEditActions, ResumeEditField} from './ResumeEditControls.h5'

export function CompletionGap({gap, editor, required = false}: {gap: GapField; editor: ResumeCompletionEditor; required?: boolean}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const helpId = useId()
  const omissionId = useId()
  const hint = renderCompletionHint(gap)
  const editing = editor.active?.kind === 'gap' && editor.active.id === gap.gapId
  const identity = gap.template === 'identity_name'
  const canClearOptionalField = !identity && !required && editor.active?.openedEmpty === false
  const save = () => void editor.save(canClearOptionalField && !normalizeGapValue(editor.active?.draft ?? '') ? 'omit' : 'fill')
  const omitLabel = identity ? '暂不填写，下载省略姓名' : required ? '不补充，下载时省略关联结果' : '不补充，移除此分句'
  if (gap.fill.state === 'omitted' && !editing && !required) return null

  return <>
    {gap.prefix}
    {editing ? (
      <span className='reffo-completion__gap-editor' role='group' aria-label={`填写${gap.label}`}>
        <span id={helpId} className='reffo-completion__gap-hint'>{hint}</span>
        <span className='reffo-completion__edit-surface'>
          <ResumeEditField editor={editor} inputRef={inputRef} label={gap.label}
            description={canClearOptionalField ? `${helpId} ${omissionId}` : helpId}
            placeholder={gap.label} submitOnEnter onSave={save} />
          {editor.error && <span className='reffo-completion__error' role='alert'>{editor.error}</span>}
          <span className='reffo-completion__edit-footer'>
            {canClearOptionalField
              ? <span id={omissionId} className='reffo-completion__omit-note'>留空保存将移除此分句</span>
              : <button type='button' className='reffo-completion__omit-action' disabled={editor.saving}
                  onClick={() => void editor.save('omit')}>{omitLabel}</button>}
            <ResumeEditActions editor={editor} saveLabel='保存' saveDisabled={editor.gapSaveDisabled} onSave={save} />
          </span>
        </span>
      </span>
    ) : (
      <span
        role='button'
        tabIndex={0}
        className={`reffo-completion__gap${gap.fill.state === 'filled' ? ' reffo-completion__gap--filled' : ''}`}
        data-gap-id={gap.gapId}
        aria-label={`${gap.fill.state === 'filled' ? '修改' : '填写'}${gap.label}`}
        onClick={() => editor.openGap(gap)}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); editor.openGap(gap) }
        }}
      >{gap.fill.state === 'filled' ? gap.fill.value : renderInlineCompletionHint(gap)}</span>
    )}
    {gap.suffix}
  </>
}
