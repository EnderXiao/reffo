import {useRef} from 'react'
import type {CompletionRowField} from '@/shared/resume-completion'
import type {ResumeCompletionEditor} from '../model/useResumeCompletionEditor'
import {ResumeEditActions, ResumeEditField} from './ResumeEditControls.h5'

function RowField({editor, field, index, onSave}: {editor: ResumeCompletionEditor; field: CompletionRowField; index: number; onSave: () => void}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  return <ResumeEditField editor={editor} inputRef={inputRef} label={`修改正文片段 ${index + 1}`}
    value={field.value} onChange={value => editor.setRowField(field.id, value)} autoFocus={index === 0} onSave={onSave} />
}

export function ResumeRowEditor({editor}: {editor: ResumeCompletionEditor}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const save = () => void editor.save()
  const fields = editor.active?.row?.fields ? JSON.parse(editor.active.draft) as CompletionRowField[] : undefined
  return <div className='reffo-completion__edit-surface reffo-completion__row-editor'>
    {fields ? fields.map((field, index) => <RowField key={field.id} editor={editor} field={field} index={index} onSave={save} />)
      : <ResumeEditField editor={editor} inputRef={inputRef} label='修改整行简历' onSave={save} />}
    {editor.error && <p className='reffo-completion__error' role='alert'>{editor.error}</p>}
    <div className='reffo-completion__edit-footer'>
      <ResumeEditActions editor={editor} saveLabel='保存整行' onSave={save} />
    </div>
  </div>
}
