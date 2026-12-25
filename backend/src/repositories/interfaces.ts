import type { RequestUserContext } from '@/auth/request-context'
import type {
  ResumeHistoryRecord,
  SaveResumeHistoryInput,
  SaveSourceResumeInput,
  SourceResumeRecord,
  UpdateResumeHistoryInput,
  ResultSessionProgressRecord,
} from '@/types'

export interface SourceResumeRepositoryContract {
  save(context: RequestUserContext, input: SaveSourceResumeInput): Promise<SourceResumeRecord> | SourceResumeRecord
  getLatest(context: RequestUserContext): Promise<SourceResumeRecord | null> | SourceResumeRecord | null
  delete(context: RequestUserContext, id: string): Promise<boolean> | boolean
}

export interface ResumeHistoryRepositoryContract {
  save(context: RequestUserContext, input: SaveResumeHistoryInput): Promise<ResumeHistoryRecord> | ResumeHistoryRecord
  /** Insert one worker-owned history for one immutable job/input pair, idempotently. */
  saveGenerated(context: RequestUserContext, jobId: string, inputDigest: string, input: SaveResumeHistoryInput): Promise<ResumeHistoryRecord> | ResumeHistoryRecord
  /** Read only the exact worker-owned output for this job/input pair. */
  findGenerated(context: RequestUserContext, jobId: string, inputDigest: string): Promise<ResumeHistoryRecord | null> | ResumeHistoryRecord | null
  list(context: RequestUserContext, limit?: number): Promise<ResumeHistoryRecord[]> | ResumeHistoryRecord[]
  findById(context: RequestUserContext, id: string): Promise<ResumeHistoryRecord | null> | ResumeHistoryRecord | null
  update(
    context: RequestUserContext,
    id: string,
    updates: UpdateResumeHistoryInput
  ): Promise<ResumeHistoryRecord | null> | ResumeHistoryRecord | null
  /** Merge server-only interview/progress metadata with CAS, preserving user-edited documents. */
  updateGenerationMetadata(context: RequestUserContext, previous: ResumeHistoryRecord, processMetadata: unknown, progress: ResultSessionProgressRecord): Promise<ResumeHistoryRecord | null> | ResumeHistoryRecord | null
  /** Server-only atomic document migration; no client snapshot is accepted. */
  upgradeCompletion(context: RequestUserContext, previous: ResumeHistoryRecord, next: ResumeHistoryRecord): Promise<ResumeHistoryRecord> | ResumeHistoryRecord
  delete(context: RequestUserContext, id: string): Promise<boolean> | boolean
  clear(context: RequestUserContext): Promise<number> | number
}
