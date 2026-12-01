import {useEffect, useLayoutEffect, type RefObject} from 'react'
import saveIcon from '@/assets/result/save.svg'
import cancelIcon from '@/assets/result/cancel.svg'
import type {ResumeCompletionEditor} from '../model/useResumeCompletionEditor'

export function ResumeEditField({editor, inputRef, label, description, placeholder, submitOnEnter = false, onSave}: {
  editor: ResumeCompletionEditor
  inputRef: RefObject<HTMLTextAreaElement>
  label: string
  description?: string
  placeholder?: string
  submitOnEnter?: boolean
  onSave: () => void
}) {
  const draft = editor.active?.draft ?? ''
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input || globalThis.CSS?.supports?.('field-sizing', 'content')) return
    const fit = () => {
      input.style.height = 'auto'
      input.style.height = `${input.scrollHeight}px`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [draft, inputRef])
  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus({preventScroll: true})
    input.setSelectionRange(input.value.length, input.value.length)
    input.scrollIntoView?.({block: 'center', behavior: 'auto'})
  }, [inputRef])

  return <textarea
    ref={inputRef}
    aria-label={label}
    aria-describedby={description}
    placeholder={placeholder}
    className='reffo-completion__edit-field'
    rows={1}
    disabled={editor.saving}
    value={draft}
    onChange={event => editor.setDraft(event.currentTarget.value)}
    onCompositionStart={() => editor.setComposing(true)}
    onCompositionEnd={() => editor.setComposing(false)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') { event.preventDefault(); void editor.cancel() }
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey || submitOnEnter && !event.shiftKey)) {
        event.preventDefault()
        onSave()
      }
    }}
  />
}

export function ResumeEditActions({editor, saveLabel, saveDisabled = false, onSave}: {
  editor: ResumeCompletionEditor
  saveLabel: string
  saveDisabled?: boolean
  onSave: () => void
}) {
  const label = editor.saving ? '保存中…' : saveLabel
  return <span className='reffo-completion__edit-controls'>
    <button type='button' className='reffo-completion__edit-button' aria-label={label} title={label} disabled={editor.saving || saveDisabled} onClick={onSave}>
      <img src={saveIcon} alt='' />
    </button>
    <button type='button' className='reffo-completion__edit-button' aria-label='取消' title='取消' disabled={editor.saving} onClick={() => void editor.cancel()}>
      <img src={cancelIcon} alt='' />
    </button>
  </span>
}
