import {useRef} from 'react'
import type {ResumeCompletionEditor} from '../model/useResumeCompletionEditor'
import {ResumeEditActions, ResumeEditField} from './ResumeEditControls.h5'

export function ResumeRowEditor({editor}: {editor: ResumeCompletionEditor}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const save = () => void editor.save()
  return <div className='reffo-completion__edit-surface reffo-completion__row-editor'>
    <ResumeEditField editor={editor} inputRef={inputRef} label='修改整行简历' onSave={save} />
    {editor.error && <p className='reffo-completion__error' role='alert'>{editor.error}</p>}
    <div className='reffo-completion__edit-footer'>
      <ResumeEditActions editor={editor} saveLabel='保存整行' onSave={save} />
    </div>
  </div>
}
