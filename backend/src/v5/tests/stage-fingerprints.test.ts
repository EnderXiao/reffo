import {expect,test} from 'bun:test'
import {resumeStageFingerprint,resumeStageCacheKey} from '@/v5/stage-fingerprints'
import {V5_PROMPT_VERSIONS} from '@/v5/prompts'
import manifest from '@/v5/prompts/manifest.json'
import {singleStepFingerprint} from '@/v5/single-step-fingerprint'
import {WRITING_COMPILER_VERSION} from '@/v5/writing/compiler'
import {ENTRY_LAYOUT_VERSION} from '@/v5/writing/entry-layout'

test('P10 changes only interview artifacts; owner and dependencies isolate reuse',()=>{
  const changed={...V5_PROMPT_VERSIONS,P10:'5.9.0-p10-test'}
  for(const stage of ['extraction','matching','generation'] as const) expect(resumeStageFingerprint(stage,changed)).toBe(resumeStageFingerprint(stage))
  expect(resumeStageFingerprint('interview',changed)).not.toBe(resumeStageFingerprint('interview'))
  expect(resumeStageCacheKey('matching','owner-a',{resume:'r',jd:'j'})).not.toBe(resumeStageCacheKey('matching','owner-b',{resume:'r',jd:'j'}))
  expect(resumeStageCacheKey('matching','owner-a',{resume:'r',jd:'j'})).not.toBe(resumeStageCacheKey('matching','owner-a',{resume:'r',jd:'j2'}))
})

test('generation fingerprints only the active entry prompt and real compiler/layout versions', () => {
  const baseline = resumeStageFingerprint('generation')
  const unused = {...V5_PROMPT_VERSIONS, P04: 'unused', P05: 'unused', P05R: 'unused',
    P06C: 'unused', P07: 'unused', P08: 'unused', P09: 'unused', P11: 'unused'}
  expect(resumeStageFingerprint('generation', unused, {...manifest.variants, P06C_STRUCTURAL: 'unused'})).toBe(baseline)
  expect(resumeStageFingerprint('generation', undefined, {...manifest.variants, P06C_ENTRY: 'changed'})).not.toBe(baseline)
  expect(resumeStageFingerprint('generation', undefined, undefined, {
    writingCompiler: WRITING_COMPILER_VERSION, entryLayout: ENTRY_LAYOUT_VERSION,
  })).toBe(baseline)
  for (const implementation of [{writingCompiler: 'changed'}, {entryLayout: 'changed'}]) {
    expect(resumeStageFingerprint('generation', undefined, undefined, implementation)).not.toBe(baseline)
  }
})

test('unused P07/P09/P11 changes do not invalidate single-step checkpoints', () => {
  const baseline = singleStepFingerprint()
  const previous = {...V5_PROMPT_VERSIONS}
  try {
    for (const component of ['P07', 'P09', 'P11'] as const) V5_PROMPT_VERSIONS[component] = 'unused-change'
    expect(singleStepFingerprint()).toBe(baseline)
  } finally { Object.assign(V5_PROMPT_VERSIONS, previous) }
})
