import {canonicalizeSourceDocument} from '@/v5/canonical-source'
import type { RequestUserContext } from '@/auth/request-context'
import type { ResumeHistoryRepositoryContract } from '@/repositories/interfaces'
import {buildResumeReviewTasks} from '@/services/resume-review-service'
import {assertExpectedHistory, historyCommitDigest, historyDocumentRef, ResumeHistoryCommitError} from '@/services/resume-history-commit'
import { createSupabaseRestClient } from '@/repositories/supabase/client'
import type { ResumeHistoryRecord, ResultSessionProgressRecord, SaveResumeHistoryInput, UpdateResumeHistoryInput } from '@/types'
import {prepareResumeHistorySnapshot, ResumeCompletionSnapshotError, withoutPendingCompletionEdits} from '@/services/resume-completion-snapshot'

const HISTORY_ID_PREFIX = 'JD'
const HISTORY_ID_SEQUENCE_LENGTH = 5
const HISTORY_ID_MAX_SEQUENCE = 99999

interface ResumeHistoryRow {
  id: string
  user_id: string
  position: string
  company: string
  name: string
  created_at: string
  updated_at: string
  quality_score: number
  match_score: number | null
  tags: string[] | null
  resume_content: string
  jd_content: string
  optimized_content: string
  optimization_suggestions: string[] | null
  changes_summary: string[] | null
  process_result: unknown | null
  result_context: ResumeHistoryRecord['result_context'] | null
  progress: ResumeHistoryRecord['progress'] | null
  card_color: string | null
  card_pattern: string | null
}

function createClient(context: RequestUserContext) {
  return createSupabaseRestClient({
    accessToken: context.accessToken,
    useServiceRole: context.useServiceRole,
  })
}

function padDatePart(value: number) {
  return String(value).padStart(2, '0')
}

function formatHistoryIdDate(dateInput?: string) {
  const date = dateInput ? new Date(dateInput) : new Date()
  const resolvedDate = Number.isNaN(date.getTime()) ? new Date() : date

  return [
    resolvedDate.getFullYear(),
    padDatePart(resolvedDate.getMonth() + 1),
    padDatePart(resolvedDate.getDate()),
  ].join('')
}

function createHistoryId(existingIds: string[], createdAt?: string) {
  const datePart = formatHistoryIdDate(createdAt)
  const idPrefix = `${HISTORY_ID_PREFIX}${datePart}`
  const pattern = new RegExp(`^${idPrefix}(\\d{${HISTORY_ID_SEQUENCE_LENGTH}})$`)
  const maxSequence = existingIds.reduce((currentMax, id) => {
    const match = id.match(pattern)

    if (!match) {
      return currentMax
    }

    return Math.max(currentMax, Number.parseInt(match[1], 10))
  }, 0)
  const nextSequence = maxSequence + 1

  if (nextSequence > HISTORY_ID_MAX_SEQUENCE) {
    throw new Error('当日历史记录编号已超过上限')
  }

  return `${idPrefix}${String(nextSequence).padStart(HISTORY_ID_SEQUENCE_LENGTH, '0')}`
}

function mapRowToRecord(row: ResumeHistoryRow): ResumeHistoryRecord {
  return {
    id: row.id,
    position: row.position,
    company: row.company,
    name: row.name,
    created_at: row.created_at,
    updated_at: row.updated_at,
    quality_score: Number(row.quality_score) || 0,
    match_score: row.match_score === null ? null : Number(row.match_score) || 0,
    tags: Array.isArray(row.tags) ? row.tags : [],
    resume_content: row.resume_content,
    jd_content: row.jd_content,
    optimized_content: row.optimized_content,
    ...(row.optimization_suggestions ? { optimization_suggestions: row.optimization_suggestions } : {}),
    ...(row.changes_summary ? { changes_summary: row.changes_summary } : {}),
    ...(row.process_result ? { process_result: row.process_result } : {}),
    ...(row.result_context ? { result_context: row.result_context } : {}),
    ...(row.progress ? { progress: row.progress } : {}),
    ...(row.card_color ? { card_color: row.card_color } : {}),
    ...(row.card_pattern ? { card_pattern: row.card_pattern } : {}),
  }
}

function toSaveRow(context: RequestUserContext, id: string, input: SaveResumeHistoryInput, updatedAt: string) {
  return {
    id,
    user_id: context.userId,
    position: input.position,
    company: input.company,
    name: input.name,
    created_at: input.created_at,
    updated_at: updatedAt,
    quality_score: input.quality_score,
    match_score: input.match_score,
    tags: input.tags,
    resume_content: input.resume_content,
    jd_content: input.jd_content,
    optimized_content: input.optimized_content,
    optimization_suggestions: input.optimization_suggestions ?? null,
    changes_summary: input.changes_summary ?? null,
    process_result: withoutPendingCompletionEdits(input.process_result) ?? null,
    result_context: input.result_context ?? null,
    progress: input.progress ?? null,
    card_color: input.card_color ?? null,
    card_pattern: input.card_pattern ?? null,
  }
}

export function resumeHistoryCommitParameters(context: RequestUserContext, input: SaveResumeHistoryInput, id: string,
  previous: ResumeHistoryRecord | null, requestDigest: string) {
  assertExpectedHistory(input, previous)
  const snapshot = prepareResumeHistorySnapshot(input, previous)
  const row = toSaveRow(context, id, snapshot, new Date().toISOString())
  const tasks = buildResumeReviewTasks(context.userId, mapRowToRecord(row))
  return {p_record: row, p_commit_id: input.commit_id ?? null, p_request_digest: requestDigest,
    p_expected: previous ? {...historyDocumentRef(previous.process_result), updatedAt: previous.updated_at} : null,
    p_tasks: tasks.map(task => ({id: task.id, owner_id: task.ownerId, history_id: task.historyId, document_id: task.documentId,
      revision: task.revision, resolved_digest: task.resolvedDigest, action_id: task.actionId, input_digest: task.inputDigest,
      task_generation: task.taskGeneration})),
    p_source_digest: canonicalizeSourceDocument(input.resume_content, 'stage-source').canonicalDocument.sha256}
}

export class SupabaseResumeHistoryRepository implements ResumeHistoryRepositoryContract {
  private async getExistingIds(context: RequestUserContext, createdAt?: string) {
    const idPrefix = `${HISTORY_ID_PREFIX}${formatHistoryIdDate(createdAt)}`
    const rows = await createClient(context).request<Array<{ id: string }>>('/rest/v1/resume_histories', {
      searchParams: {
        select: 'id',
        user_id: `eq.${context.userId}`,
        id: `like.${idPrefix}%`,
      },
    })

    return rows.map(row => row.id)
  }

  async findGenerated(context:RequestUserContext,jobId:string,inputDigest:string):Promise<ResumeHistoryRecord|null> {
    if(!context.useServiceRole||!jobId||!/^[a-f0-9]{64}$/.test(inputDigest))throw new ResumeHistoryCommitError('RESUME_GENERATION_ORIGIN_CONFLICT','生成历史来源无效')
    const client=createSupabaseRestClient({useServiceRole:true})
    const origins=await client.request<Array<{history_id:string;input_digest:string}>>('/rest/v1/resume_generation_history_origins',{searchParams:{owner_id:'eq.'+context.userId,job_id:'eq.'+jobId,limit:1,select:'history_id,input_digest'}})
    const origin=origins[0]
    if(!origin){if(await this.findById(context,'JD-'+jobId))throw new ResumeHistoryCommitError('RESUME_GENERATION_ORIGIN_CONFLICT','历史编号已被其他内容占用');return null}
    if(origin.input_digest!==inputDigest||origin.history_id!=='JD-'+jobId)throw new ResumeHistoryCommitError('RESUME_GENERATION_ORIGIN_CONFLICT','历史编号已被其他内容占用')
    const current=await this.findById(context,origin.history_id)
    if(!current)throw new ResumeHistoryCommitError('RESUME_GENERATION_ORIGIN_CONFLICT','生成历史记录已删除')
    return current
  }

  async saveGenerated(context:RequestUserContext,jobId:string,inputDigest:string,input:SaveResumeHistoryInput):Promise<ResumeHistoryRecord> {
    if(!context.useServiceRole||input.id!=='JD-'+jobId||!input.server_generated||input.generation_origin?.jobId!==jobId||input.generation_origin.inputDigest!==inputDigest||!/^[a-f0-9]{64}$/.test(inputDigest))throw new ResumeHistoryCommitError('RESUME_GENERATION_ORIGIN_CONFLICT','生成历史来源无效')
    const row=toSaveRow(context,input.id,input,new Date().toISOString())
    const tasks=buildResumeReviewTasks(context.userId,mapRowToRecord(row))
    const result=await createSupabaseRestClient({useServiceRole:true}).request<{record?:ResumeHistoryRow;conflict?:string}>('/rest/v1/rpc/commit_generated_resume_history',{method:'POST',body:{p_owner_id:context.userId,p_job_id:jobId,p_input_digest:inputDigest,p_record:row,p_tasks:tasks.map(task=>({id:task.id,owner_id:task.ownerId,history_id:task.historyId,document_id:task.documentId,revision:task.revision,resolved_digest:task.resolvedDigest,action_id:task.actionId,input_digest:task.inputDigest,task_generation:task.taskGeneration})),p_source_digest:canonicalizeSourceDocument(input.resume_content,'stage-source').canonicalDocument.sha256}})
    if(result.conflict||!result.record)throw new ResumeHistoryCommitError('RESUME_GENERATION_ORIGIN_CONFLICT','历史编号已被其他内容占用或输入已改变')
    return mapRowToRecord(result.record)
  }

  async save(context: RequestUserContext, input: SaveResumeHistoryInput, requestDigestOverride?: string): Promise<ResumeHistoryRecord> {
    const requestDigest = requestDigestOverride ?? historyCommitDigest(input)
    const client = createSupabaseRestClient({useServiceRole: true})
    // Check the acknowledgement before replay; an earlier successful response may have been lost.
    if (input.commit_id) {
      const commits = await client.request<Array<{request_digest: string; acknowledgement: ResumeHistoryRow & {commit_ack?: ResumeHistoryRecord['commit_ack']}}>>('/rest/v1/resume_history_commits', {
        searchParams: {owner_id: `eq.${context.userId}`, commit_id: `eq.${input.commit_id}`, select: 'request_digest,acknowledgement', limit: 1}})
      const commit = commits[0]
      if (commit) {
        if (commit.request_digest !== requestDigest) throw new ResumeHistoryCommitError('RESUME_COMMIT_CONFLICT', '本次提交编号已用于其他修改，请重新保存')
        return {...mapRowToRecord(commit.acknowledgement), ...(commit.acknowledgement.commit_ack ? {commit_ack: commit.acknowledgement.commit_ack} : {})}
      }
    }
    const previous = input.id?.trim() ? await this.findById(context, input.id.trim()) : null
    const id = input.id?.trim() || createHistoryId(await this.getExistingIds(context, input.created_at), input.created_at)
    const result = await client.request<{record?: ResumeHistoryRow; commit_ack?: ResumeHistoryRecord['commit_ack']; conflict?: string}>('/rest/v1/rpc/commit_resume_history', {
      method: 'POST', body: {p_owner_id: context.userId, ...resumeHistoryCommitParameters(context, input, id, previous, requestDigest)}})
    if (result.conflict || !result.record) throw new ResumeHistoryCommitError(result.conflict === 'commit' ? 'RESUME_COMMIT_CONFLICT' : 'RESUME_VERSION_CONFLICT', '当前稿已更新或提交不一致，请保留本地修改并核对版本')
    return {...mapRowToRecord(result.record), ...(result.commit_ack ? {commit_ack: result.commit_ack} : {})}
  }

  async list(context: RequestUserContext, limit = 100): Promise<ResumeHistoryRecord[]> {
    const rows = await createClient(context).request<ResumeHistoryRow[]>('/rest/v1/resume_histories', {
      searchParams: {
        select: '*',
        user_id: `eq.${context.userId}`,
        order: 'created_at.desc,updated_at.desc',
        limit,
      },
    })

    return rows.map(row => mapRowToRecord(row))
  }

  async findById(context: RequestUserContext, id: string): Promise<ResumeHistoryRecord | null> {
    const rows = await createClient(context).request<ResumeHistoryRow[]>('/rest/v1/resume_histories', {
      searchParams: {
        select: '*',
        user_id: `eq.${context.userId}`,
        id: `eq.${id}`,
        limit: 1,
      },
    })

    return rows[0] ? mapRowToRecord(rows[0]) : null
  }

  async updateGenerationMetadata(
    context: RequestUserContext,
    previous: ResumeHistoryRecord,
    processMetadata: unknown,
    progress: ResultSessionProgressRecord
  ): Promise<ResumeHistoryRecord | null> {
    const result = await createSupabaseRestClient({useServiceRole: true}).request<
      {record?: ResumeHistoryRow; conflict?: string}
    >('/rest/v1/rpc/update_generation_interview_sidecar', {
      method: 'POST',
      body: {
        p_owner_id: context.userId,
        p_history_id: previous.id,
        p_expected_updated_at: previous.updated_at,
        p_expected_process_result: previous.process_result ?? null,
        p_process_metadata: processMetadata ?? null,
        p_progress: progress,
      },
    })
    if (result?.conflict || !result?.record) {
      return null
    }
    return mapRowToRecord(result.record)
  }

  async update(
    context: RequestUserContext,
    id: string,
    updates: UpdateResumeHistoryInput
  ): Promise<ResumeHistoryRecord | null> {
    const existing = await this.findById(context, id)

    if (!existing) {
      return null
    }

    return this.save(context, {
      id,
      position: updates.position ?? existing.position,
      company: updates.company ?? existing.company,
      name: updates.name ?? existing.name,
      created_at: updates.created_at ?? existing.created_at,
      quality_score: updates.quality_score ?? existing.quality_score,
      match_score: updates.match_score === undefined ? existing.match_score : updates.match_score,
      tags: updates.tags ?? existing.tags,
      resume_content: updates.resume_content ?? existing.resume_content,
      jd_content: updates.jd_content ?? existing.jd_content,
      optimized_content: updates.optimized_content ?? existing.optimized_content,
      optimization_suggestions: updates.optimization_suggestions ?? existing.optimization_suggestions,
      changes_summary: updates.changes_summary ?? existing.changes_summary,
      process_result: updates.process_result ?? existing.process_result,
      completion_edit: updates.completion_edit,
      commit_id: updates.commit_id,
      server_generated: updates.server_generated,
      expected_document: updates.expected_document,
      action_baseline: updates.action_baseline,
      completion_baseline: updates.completion_baseline,
      result_context: updates.result_context ?? existing.result_context,
      progress: updates.progress ?? existing.progress,
      card_color: updates.card_color ?? existing.card_color,
      card_pattern: updates.card_pattern ?? existing.card_pattern,
    }, historyCommitDigest({id, ...updates} as SaveResumeHistoryInput))
  }

  async upgradeCompletion(context: RequestUserContext, previous: ResumeHistoryRecord, next: ResumeHistoryRecord): Promise<ResumeHistoryRecord> {
    const now = new Date().toISOString()
    const row = toSaveRow(context, previous.id, next, now)
    const tasks = buildResumeReviewTasks(context.userId, next)
    const result = await createSupabaseRestClient({useServiceRole: true}).request<{record?: ResumeHistoryRow; conflict?: string}>('/rest/v1/rpc/commit_resume_history', {
      method: 'POST', body: {p_owner_id: context.userId, p_record: row, p_commit_id: null,
        p_request_digest: historyCommitDigest(next),
        p_expected: {...historyDocumentRef(previous.process_result), updatedAt: previous.updated_at, processResult: previous.process_result ?? null},
        p_tasks: tasks.map(task => ({id: task.id, owner_id: task.ownerId, history_id: task.historyId, document_id: task.documentId,
          revision: task.revision, resolved_digest: task.resolvedDigest, action_id: task.actionId, input_digest: task.inputDigest, task_generation: task.taskGeneration})),
        p_task_ttl_ms: 72 * 60 * 60 * 1000, p_source_digest: canonicalizeSourceDocument(next.resume_content, 'stage-source').canonicalDocument.sha256}})
    if (result.conflict || !result.record) throw new ResumeHistoryCommitError('RESUME_VERSION_CONFLICT', '当前稿已更新，请保留本地修改并重新打开')
    return mapRowToRecord(result.record)
  }

  async delete(context: RequestUserContext, id: string): Promise<boolean> {
    const existing = await this.findById(context, id)

    if (!existing) {
      return false
    }

    await createClient(context).request<unknown>('/rest/v1/resume_histories', {
      method: 'DELETE',
      searchParams: {
        user_id: `eq.${context.userId}`,
        id: `eq.${id}`,
      },
    })

    return true
  }

  async clear(context: RequestUserContext): Promise<number> {
    const existing = await this.list(context)

    if (existing.length === 0) {
      return 0
    }

    await createClient(context).request<unknown>('/rest/v1/resume_histories', {
      method: 'DELETE',
      searchParams: {
        user_id: `eq.${context.userId}`,
      },
    })

    return existing.length
  }
}

export const supabaseResumeHistoryRepository = new SupabaseResumeHistoryRepository()
