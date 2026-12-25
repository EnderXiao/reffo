import type {GenerationTask} from '@/services/backgroundGeneration'
import type {ProcessResult} from '@/types'

export function isNewGenerationResultRevision(currentRevision: number, incomingRevision: number) {
  return Number.isFinite(incomingRevision) && incomingRevision > currentRevision
}

export function isPersistedGenerationHistoryId(id: string | null | undefined): id is string {
  return Boolean(id) && !id!.startsWith('GUEST-') && !id!.startsWith('JOB-')
}

export function getGenerationSnapshotProgress(task: GenerationTask) {
  return task.progress
}

export function getGenerationFailureStage(task: GenerationTask): 'analysis' | 'matching' | 'optimized' | 'interview' | null {
  if (task.failure?.stage === 'saving') return null
  const failedStage = (['analysis', 'matching', 'optimized', 'interview'] as const)
    .find(stage => task.progress?.[stage] === 'failed')
  return failedStage ?? null
}

export function mergeGenerationSnapshotResult(
  current: ProcessResult | null,
  incoming: ProcessResult,
  preserveLocalOptimized: boolean,
): ProcessResult {
  if (!current || !preserveLocalOptimized) return incoming
  return {
    ...incoming,
    optimized: current.optimized,
  }
}
