import {summarizeGenerationJob, type GenerationJob} from '@/types/generation-job'

export const generationJobEventStreamKey=(owner:string)=>owner

export interface GenerationJobUpdatedEvent {
  userId: string
  principalKind: 'user' | 'guest'
  job: ReturnType<typeof summarizeGenerationJob>
}

type Listener = (event: GenerationJobUpdatedEvent) => void

const listeners = new Set<Listener>()

export function publishGenerationJobUpdate(job: GenerationJob) {
  const event: GenerationJobUpdatedEvent = {
    userId: job.user_id,
    principalKind: job.principal_kind ?? (job.user_id.startsWith('guest:') ? 'guest' : 'user'),
    job: summarizeGenerationJob(job),
  }

  listeners.forEach(listener => listener(event))
}

export function subscribeGenerationJobUpdates(listener: Listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
