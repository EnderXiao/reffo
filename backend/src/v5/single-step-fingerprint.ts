import {createDigest} from '@/harness/run-context'
import {resumeStageFingerprint} from '@/v5/stage-fingerprints'
import {V5_WORKFLOW_VERSION} from '@/v5/types'

// A single-step checkpoint can contain extraction, matching and generated artifacts;
// aggregate only the actual stages rather than invalidating on unrelated manifest entries.
export function singleStepFingerprint() {
  return createDigest({workflow: V5_WORKFLOW_VERSION, protocol: 'v5-single-step-v4',
    stages: {
      extraction: resumeStageFingerprint('extraction'),
      matching: resumeStageFingerprint('matching'),
      generation: resumeStageFingerprint('generation'),
      interview: resumeStageFingerprint('interview'),
    }})
}
