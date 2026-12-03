import {resumeExportApi} from '@/services/resumeExport'
import {useState} from 'react'
import {fireEvent, render, screen, waitFor} from '@testing-library/react'
import {renderCompletionHint, createPlainCompletionDocument, createCompletionDocument, findGap, serializeDraft, type ResumeCompletionDocument} from '@/shared/resume-completion'
import {ResumePanel} from '../components/ResumePanel.h5'
import {completionFixture, completionResult} from './completionFixture'

function Harness({initial = completionFixture(), commit = async () => undefined, onDocument}: {initial?: ResumeCompletionDocument; commit?: () => Promise<void>; onDocument?: (doc: ResumeCompletionDocument) => void}) {
  const [result, setResult] = useState(() => completionResult(initial))
  return <ResumePanel result={result} companyName='测试公司' positionName='产品经理'
    prepareDownload={async () => ({historyId: 'saved', documentId: result.optimized.completion_document!.documentId, revision: result.optimized.completion_document!.revision})}
    onOptimizedResumeChange={async () => undefined}
    onCompletionDocumentChange={async doc => {
      setResult(current => ({...current, optimized: {...current.optimized, completion_document: doc, optimized_resume: serializeDraft(doc)}}))
      onDocument?.(doc)
      await commit()
    }} />
}

describe('相契简历原位填写', () => {
  test.each(['partial_recovery', 'draft_only', 'blocked'] as const)('交付状态%s不在正文前插入说明，原位填写保留', state => {
    const result = completionResult()
    result.optimized.delivery_state = {version: 'resume-delivery-state-v1', state, reasons: ['一条经历使用局部安全恢复。'],
      gates: [{gate: 'structure_identity', state: 'warning', reasons: ['姓名仍待本人填写。']}]}
    render(<ResumePanel result={result} companyName='测试公司' positionName='产品经理' onOptimizedResumeChange={async () => undefined} />)
    expect(screen.queryByText('一条经历使用局部安全恢复。')).toBeNull()
    expect(screen.queryByText('姓名仍待本人填写。')).toBeNull()
    expect(screen.getByRole('button', {name: '填写实际交付名称'})).toBeTruthy()
  })

  test('正文前不展示修改清单和定位提示，仍能高亮当前锚点', () => {
    const result = completionResult(), document = result.optimized.completion_document!
    result.optimized.change_manifest = {version: 'resume-change-manifest-v1', documentId: document.documentId, revision: document.revision,
      items: [{actionId: 'action-1', category: 'adopted', description: '调整说明', anchors: []}],
      structureChanges: [{changeId: 'remove', kind: 'removed', description: '本版未保留独立研究项目。', sourceScopeIds: ['project'], beforeQuotes: [], anchors: [], validation: 'source_bound'}]}
    render(<ResumePanel result={result} companyName='测试公司' positionName='产品经理' onOptimizedResumeChange={async () => undefined}
      reference={{blockId: 'bullet', location: '工作经历第一行', quote: '参与需求梳理'}} />)
    expect(screen.queryByText('本次简历调整')).toBeNull()
    expect(screen.queryByText('调整说明')).toBeNull()
    expect(screen.queryByText('本版未保留独立研究项目。')).toBeNull()
    expect(screen.queryByText(/已定位/)).toBeNull()
    expect(globalThis.document.querySelector('[data-block-id="bullet"]')?.classList.contains('reffo-result__markdown-line--located')).toBe(true)
  })

  test('v4单格只显示一份单句提示，填写后可直接保存', async () => {
    const base = completionFixture()
    const document = createCompletionDocument({...base, schemaVersion: 'resume-completion-v4', blocks: base.blocks.map(block => ({...block,
      segments: block.segments.map(segment => segment.kind === 'optional_gap_clause' ? {...segment, detailId: 'deliverable-detail',
        hint: '补上你交付的设计产物，体现方案落地能力。'} : segment)}))})
    const commit = jest.fn().mockResolvedValue(undefined)
    render(<ResumePanel result={completionResult(document)} companyName='公司' positionName='岗位' onOptimizedResumeChange={async () => undefined}
      onCompletionDocumentChange={commit} />)
    const hint = '补上你交付的设计产物，体现方案落地能力。'
    expect(screen.getAllByText(hint.slice(0, -1))).toHaveLength(1)
    expect(globalThis.document.querySelector('.reffo-result__markdown-text')?.textContent).not.toContain('。。')
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    expect(screen.getAllByText(hint)).toHaveLength(1)
    expect(screen.getByLabelText('实际交付名称').getAttribute('placeholder')).toBe('实际交付名称')
    fireEvent.change(screen.getByLabelText('实际交付名称'), {target: {value: '业务流程原型'}})
    fireEvent.keyDown(screen.getByLabelText('实际交付名称'), {key: 'Enter'})
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(/本人核对|确认依据/)).toBeNull()
    expect(commit.mock.calls[0][0].blocks[0].segments[1].fill).toMatchObject({state: 'filled', value: '业务流程原型'})
  })

  test('旧简历的候选项不展示，手动填写仅更新目标空位', async () => {
    const onDocument = jest.fn()
    render(<Harness onDocument={onDocument} />)
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    const input = screen.getByLabelText('实际交付名称') as HTMLTextAreaElement
    expect(input.value).toBe('')
    expect(screen.getAllByText(renderCompletionHint(findGap(completionFixture(), 'deliverable')!))).toHaveLength(1)
    expect(screen.queryByRole('button', {name: '类别示例：页面原型'})).toBeNull()
    expect(screen.queryByRole('button', {name: '源文参考：原文设计稿'})).toBeNull()
    expect(screen.queryByText(/参考项可继续修改/)).toBeNull()
    fireEvent.change(input, {target: {value: '收银页面交互稿'}})
    expect(onDocument).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', {name: '保存'}))
    await waitFor(() => expect(screen.getByRole('button', {name: '修改实际交付名称'}).textContent).toBe('收银页面交互稿'))
    const doc = onDocument.mock.calls[0][0] as ResumeCompletionDocument
    expect(doc.blocks[0].segments[0]).toEqual(completionFixture().blocks[0].segments[0])
    expect(doc.blocks[0].segments[2]).toEqual(completionFixture().blocks[0].segments[2])
    expect(doc.revision).toBe(1)
    expect(screen.queryByText('还有 1 处待补')).toBeNull()
  })

  test('空白填空无法通过保存按钮或 Enter 提交，清空后重新禁用', async () => {
    const onDocument = jest.fn()
    render(<Harness onDocument={onDocument} />)
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    const input = screen.getByLabelText('实际交付名称')
    const save = screen.getByRole<HTMLButtonElement>('button', {name: '保存'})

    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    fireEvent.keyDown(input, {key: 'Enter'})
    expect(onDocument).not.toHaveBeenCalled()

    fireEvent.change(input, {target: {value: ' \t\n　'}})
    expect(save.disabled).toBe(true)
    fireEvent.keyDown(input, {key: 'Enter'})
    expect(onDocument).not.toHaveBeenCalled()

    fireEvent.change(input, {target: {value: '交互原型'}})
    expect(save.disabled).toBe(false)
    fireEvent.change(input, {target: {value: ''}})
    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    fireEvent.keyDown(input, {key: 'Enter'})
    expect(onDocument).not.toHaveBeenCalled()

    fireEvent.change(input, {target: {value: '交互原型'}})
    fireEvent.click(save)
    await waitFor(() => expect(onDocument).toHaveBeenCalledTimes(1))
  })

  test('保存失败保留输入，重试不重复增加版本', async () => {
    const commit = jest.fn().mockRejectedValueOnce(new Error('磁盘写入失败')).mockResolvedValue(undefined)
    const onDocument = jest.fn()
    render(<Harness commit={commit} onDocument={onDocument} />)
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    fireEvent.change(screen.getByLabelText('实际交付名称'), {target: {value: '交互原型'}})
    fireEvent.click(screen.getByRole('button', {name: '保存'}))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('未保存，可重试'))
    expect((screen.getByLabelText('实际交付名称') as HTMLInputElement).value).toBe('交互原型')
    fireEvent.click(screen.getByRole('button', {name: '保存'}))
    await waitFor(() => expect(screen.queryByLabelText('实际交付名称')).toBeNull())
    expect(onDocument.mock.calls.map(call => call[0].revision)).toEqual([1, 1])
  })

  test('移除失败后通过“不补充”重试原提交并保留撤销', async () => {
    const commit = jest.fn().mockRejectedValueOnce(new Error('磁盘写入失败')).mockResolvedValue(undefined)
    const onDocument = jest.fn()
    render(<Harness commit={commit} onDocument={onDocument} />)
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    fireEvent.click(screen.getByRole('button', {name: '不补充，移除此分句'}))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('未保存，可重试'))
    fireEvent.click(screen.getByRole('button', {name: '不补充，移除此分句'}))
    await waitFor(() => expect(screen.queryByLabelText('实际交付名称')).toBeNull())
    expect(onDocument.mock.calls.map(call => call[0].revision)).toEqual([1, 1])
    expect(serializeDraft(onDocument.mock.calls[1][0])).toBe('- 参与需求梳理，支持评审。')
    fireEvent.click(screen.getByRole('button', {name: '撤销移除'}))
    await waitFor(() => expect(screen.getByRole('button', {name: '填写实际交付名称'})).toBeTruthy())
  })

  test('多行编辑失败后修改草稿，重新提交替换完整原编辑范围', async () => {
    const commit = jest.fn().mockRejectedValueOnce(new Error('磁盘写入失败')).mockResolvedValue(undefined)
    const onDocument = jest.fn()
    render(<Harness initial={createPlainCompletionDocument('- 原正文。')} commit={commit} onDocument={onDocument} />)
    fireEvent.click(screen.getByRole('button', {name: '修改第 1 行'}))
    fireEvent.change(screen.getByLabelText('修改整行简历'), {target: {value: '- 已编辑 A。\n- 已编辑 B。'}})
    fireEvent.click(screen.getByRole('button', {name: '保存整行'}))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('未保存，可重试'))
    fireEvent.change(screen.getByLabelText('修改整行简历'), {target: {value: '- 已编辑 A。\n- 改为 C。'}})
    fireEvent.click(screen.getByRole('button', {name: '保存整行'}))
    await waitFor(() => expect(screen.queryByLabelText('修改整行简历')).toBeNull())
    expect(onDocument.mock.calls.map(call => call[0].revision)).toEqual([1, 2])
    expect(serializeDraft(onDocument.mock.calls[1][0])).toBe('- 已编辑 A。\n- 改为 C。')
  })

  test('失败提交后取消也遇到写入失败，重试取消保存同一回退稿', async () => {
    const commit = jest.fn().mockRejectedValueOnce(new Error('磁盘写入失败'))
      .mockRejectedValueOnce(new Error('磁盘仍不可用')).mockResolvedValue(undefined)
    const onDocument = jest.fn()
    render(<Harness commit={commit} onDocument={onDocument} />)
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    fireEvent.change(screen.getByLabelText('实际交付名称'), {target: {value: '交互原型'}})
    fireEvent.click(screen.getByRole('button', {name: '保存'}))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('未保存，可重试'))
    fireEvent.click(screen.getByRole('button', {name: '取消'}))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('取消未保存成功'))
    fireEvent.click(screen.getByRole('button', {name: '取消'}))
    await waitFor(() => expect(screen.queryByLabelText('实际交付名称')).toBeNull())
    expect(onDocument.mock.calls.map(call => call[0].revision)).toEqual([1, 2, 2])
    expect(screen.getByRole('button', {name: '填写实际交付名称'})).toBeTruthy()
  })

  test('取消丢弃输入；移除完整补充分句并可撤销', async () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    fireEvent.change(screen.getByLabelText('实际交付名称'), {target: {value: '未保存内容'}})
    fireEvent.click(screen.getByRole('button', {name: '取消'}))
    expect(screen.getByRole('button', {name: '填写实际交付名称'})).toBeTruthy()
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    fireEvent.click(screen.getByRole('button', {name: '不补充，移除此分句'}))
    await waitFor(() => expect(screen.queryByLabelText('实际交付名称')).toBeNull())
    expect(screen.queryByText('，交付设计产物')).toBeNull()
    fireEvent.click(screen.getByRole('button', {name: '撤销移除'}))
    await waitFor(() => expect(screen.getByRole('button', {name: '填写实际交付名称'})).toBeTruthy())
  })

  test('撤销写入失败时保留重试入口，不被新编辑覆盖', async () => {
    const commit = jest.fn().mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('磁盘写入失败')).mockResolvedValue(undefined)
    const onDocument = jest.fn()
    render(<Harness commit={commit} onDocument={onDocument} />)
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    fireEvent.click(screen.getByRole('button', {name: '不补充，移除此分句'}))
    await waitFor(() => expect(screen.queryByLabelText('实际交付名称')).toBeNull())
    fireEvent.click(screen.getByRole('button', {name: '撤销移除'}))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('撤销未保存'))
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    expect(screen.queryByLabelText('实际交付名称')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('请先重试保存撤销操作')
    fireEvent.click(screen.getByRole('button', {name: '撤销移除'}))
    await waitFor(() => expect(screen.queryByRole('button', {name: '撤销移除'})).toBeNull())
    expect(onDocument.mock.calls.map(call => call[0].revision)).toEqual([1, 2, 2])
  })

  test('整行编辑只加载正文并在保存后保留待补入口', async () => {
    const onDocument = jest.fn()
    render(<Harness onDocument={onDocument} />)
    fireEvent.click(screen.getByRole('button', {name: '修改第 1 行'}))
    const inputs = screen.getAllByRole('textbox') as HTMLTextAreaElement[]
    expect(inputs.map(input => input.value)).toEqual(['参与需求梳理', '，支持评审。'])
    expect(inputs.some(input => /待补|待完善|实际交付名称/.test(input.value))).toBe(false)
    fireEvent.change(inputs[0], {target: {value: '参与需求梳理与评审'}})
    fireEvent.click(screen.getByRole('button', {name: '保存整行'}))
    await waitFor(() => expect(screen.queryByLabelText('修改正文片段 1')).toBeNull())
    expect(findGap(onDocument.mock.calls[0][0], 'deliverable')?.fill.state).toBe('empty')
    expect(screen.getByRole('button', {name: '填写实际交付名称'})).toBeTruthy()
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    fireEvent.change(screen.getByLabelText('实际交付名称'), {target: {value: '页面原型'}})
    fireEvent.click(screen.getByRole('button', {name: '保存'}))
    await waitFor(() => expect(screen.getByRole('button', {name: '修改实际交付名称'})).toBeTruthy())
  })

  test('只有待补字段的行只提供填空入口', () => {
    const document = createCompletionDocument({schemaVersion: 'resume-completion-v4', documentId: 'identity-only', blocks: [
      {blockId: 'identity', kind: 'heading1', prefix: '# ', segments: [{kind: 'identity_gap', gapId: 'identity-name',
        detailId: 'name-detail', template: 'identity_name', element: 'identity', prefix: '', suffix: '', label: '姓名',
        instruction: '填写希望出现在简历中的真实姓名', benefit: '便于招聘方识别与联系；未填写时下载将省略姓名', fill: {state: 'empty'}}]},
    ]})
    render(<Harness initial={document} />)
    expect(screen.getByRole('button', {name: '填写姓名'})).toBeTruthy()
    expect(screen.queryByRole('button', {name: '修改第 1 行'})).toBeNull()
  })

  test('组合输入的 Enter 不保存，主动省略可移除可选补充分句', async () => {
    const onDocument = jest.fn()
    render(<Harness onDocument={onDocument} />)
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    const input = screen.getByLabelText('实际交付名称')
    fireEvent.compositionStart(input)
    fireEvent.change(input, {target: {value: '原型'}})
    fireEvent.keyDown(input, {key: 'Enter', isComposing: true})
    expect(onDocument).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input)
    fireEvent.change(input, {target: {value: '   '}})
    fireEvent.click(screen.getByRole('button', {name: '不补充，移除此分句'}))
    await waitFor(() => expect(screen.queryByLabelText('实际交付名称')).toBeNull())
    expect(serializeDraft(onDocument.mock.calls[0][0])).toBe('- 参与需求梳理，支持评审。')
    expect(screen.getByRole('button', {name: '撤销移除'})).toBeTruthy()
  })

  test('认证 PDF 下载保留在线文档，编辑时禁止下载', async () => {
    const createObjectURL = jest.fn((_blob: Blob) => 'blob:resume')
    Object.defineProperty(URL, 'createObjectURL', {configurable: true, value: createObjectURL})
    Object.defineProperty(URL, 'revokeObjectURL', {configurable: true, value: jest.fn()})
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const create = jest.spyOn(resumeExportApi, 'create').mockImplementation(async target => ({export_id: 'export-test', status: 'ready',
      document_id: target.documentId, revision: target.revision, disposition: 'application_ready', reason_codes: [],
      file_name: '测试用户_学校_产品经理.pdf', omitted_count: 1, omitted_claim_count: 1, download_path: '/authenticated-file'}))
    const file = jest.spyOn(resumeExportApi, 'file').mockResolvedValue(new Uint8Array([37, 80, 68, 70, 45]).buffer)

    render(<Harness />)
    fireEvent.click(screen.getByRole('button', {name: '填写实际交付名称'}))
    fireEvent.click(screen.getByRole('button', {name: '下载'}))
    expect(createObjectURL).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', {name: '取消'}))
    fireEvent.click(screen.getByRole('button', {name: '下载'}))
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1))
    const blob = createObjectURL.mock.calls[0][0] as Blob
    expect(blob.type).toBe('application/pdf')
    expect(create).toHaveBeenCalledWith({historyId: 'saved', documentId: 'fixture-document', revision: 0}, expect.any(String))
    expect(screen.getByRole('button', {name: '填写实际交付名称'})).toBeTruthy()
    expect(click).toHaveBeenCalledTimes(1)
    click.mockRestore()
    create.mockRestore()
    file.mockRestore()
  })
})
