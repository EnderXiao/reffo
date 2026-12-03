import {applyCompletionCommand, createPlainCompletionDocument} from '@/shared/resume-completion'
import type {ProcessResult, ResumeHistory} from '@/types'
import type {LatestResultSession} from '@/utils/result-session'
import {completionFixture, completionResult, reorderJsonKeys} from './completionFixture'
import {historyCompletionBaseline, mergeHistoryRequirementAnalysis, resolveHistorySession, resultSnapshotKey, sameCompletionState} from '../model/completionSession'
import {requirementAnalysisFixture} from '@/utils/__tests__/fixtures/requirement-analysis'

function historyFixture(): ResumeHistory {
  const result = completionResult()
  return {id: 'history', name: '测试用户', position: '产品经理', company: '测试公司', createdAt: '2026-11-10', qualityScore: 80,
    matchScore: 80, tags: [], resumeContent: '# 源简历', jdContent: '岗位职责', optimizedContent: result.optimized.optimized_resume, processResult: result}
}

function editedSession(history: ResumeHistory): LatestResultSession {
  const document = completionFixture()
  const changed = applyCompletionCommand(document, {documentId: document.documentId, baseRevision: 0, gapId: 'deliverable', type: 'fill', value: '页面原型'})
  if (!changed.ok) throw new Error('fixture failed')
  return {result: completionResult(changed.document), context: {company: '测试公司', position: '产品经理', resumeContent: '# 源简历', jdContent: '岗位职责'},
    originHistoryId: history.id, baseHistorySnapshot: historyCompletionBaseline(history)}
}

describe('填写会话与历史恢复', () => {
  test('只读画像升级保留填写稿、编辑日志和保存状态，且只应用于同一历史', () => {
    const history = historyFixture()
    const process = history.processResult as ProcessResult
    process.matching.requirement_analysis = {...requirementAnalysisFixture, portraitStatus: 'recovered'}
    const session = editedSession(history)
    const upgraded = mergeHistoryRequirementAnalysis(session, history)
    expect(upgraded.result.matching.requirement_analysis).toEqual(process.matching.requirement_analysis)
    expect(upgraded.result.optimized).toBe(session.result.optimized)
    expect(resultSnapshotKey(upgraded.result)).toBe(resultSnapshotKey(session.result))
    expect(resolveHistorySession(history, process, upgraded)).toBe('session')
    expect(mergeHistoryRequirementAnalysis(session, {...history, id: 'other'})).toBe(session)
  })
  test('本地编辑只恢复到自己的历史，双方变化时保留冲突', () => {
    const history = historyFixture()
    const session = editedSession(history)
    expect(resolveHistorySession(history, history.processResult!, session)).toBe('session')
    expect(resolveHistorySession({...history, id: 'other'}, history.processResult!, session)).toBe('history')
    const remoteResult = completionResult(createPlainCompletionDocument('# 远端更新'))
    expect(resolveHistorySession({...history, optimizedContent: remoteResult.optimized.optimized_resume, processResult: remoteResult}, remoteResult, session)).toBe('conflict')
  })

  test('正文相同但空位状态不同，不能假装同一历史快照', () => {
    const history = historyFixture()
    const session = editedSession(history)
    const plain = completionResult(createPlainCompletionDocument(session.result.optimized.optimized_resume))
    expect(sameCompletionState(plain.optimized, session.result.optimized)).toBe(false)
    expect(resolveHistorySession({...history, optimizedContent: plain.optimized.optimized_resume, processResult: plain}, plain, session)).toBe('conflict')
  })

  test('历史已与会话完全相同，恢复为已保存；外观更新时间不造成冲突', () => {
    const history = historyFixture()
    const session = editedSession(history)
    expect(resolveHistorySession({...history, updatedAt: '2030-01-01'}, history.processResult!, session)).toBe('session')
    expect(resolveHistorySession({...history, optimizedContent: session.result.optimized.optimized_resume, processResult: session.result}, session.result, session)).toBe('history')
  })
})


test('读取稿仅对象键顺序变化时，恢复为已保存并生成相同快照键', () => {
  const history = historyFixture()
  const session = editedSession(history)
  const stored = reorderJsonKeys(session.result)
  expect(JSON.stringify(stored)).not.toBe(JSON.stringify(session.result))
  expect(sameCompletionState(stored.optimized, session.result.optimized)).toBe(true)
  expect(resultSnapshotKey(stored)).toBe(resultSnapshotKey(session.result))
  expect(resolveHistorySession({...history, optimizedContent: stored.optimized.optimized_resume,
    processResult: stored}, stored, session)).toBe('history')
  const changed = reorderJsonKeys(stored)
  changed.optimized.completion_document!.blocks[0].segments.reverse()
  expect(sameCompletionState(changed.optimized, stored.optimized)).toBe(false)
})
