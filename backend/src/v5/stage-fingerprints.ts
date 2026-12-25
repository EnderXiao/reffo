import {createCanonicalDigest} from '@/harness/run-context'
import {env} from '@/config/env'
import {V5_PROMPT_VERSIONS} from '@/v5/prompts'
import {RESUME_EXTRACTION_CHUNK_PLAN_VERSION} from '@/v5/chunked-resume-extraction'
import {ENTRY_WRITING_POLICY, SKELETON_POLICY_VERSION} from '@/v5/writing/entries'
import {WRITING_COMPILER_VERSION} from '@/v5/writing/compiler'
import {ENTRY_LAYOUT_VERSION} from '@/v5/writing/entry-layout'
import manifest from '@/v5/prompts/manifest.json'

export type ResumeCachedStage = 'extraction' | 'matching' | 'generation' | 'interview'
export function resumeStageFingerprint(
  stage: ResumeCachedStage,
  versions: Record<string, string> = V5_PROMPT_VERSIONS,
  variants: Partial<typeof manifest.variants> = manifest.variants,
  implementationVersions: Partial<{writingCompiler: string; entryLayout: string}> = {},
) {
  const provider = {model: env.AI_MODEL,endpoint: env.OPENAI_BASE_URL,structuredOutput: env.V5_STRUCTURED_OUTPUT_MODE,
    thinking: stage === 'extraction' ? env.DEEPSEEK_P01_THINKING_MODE
      : stage === 'generation' ? env.DEEPSEEK_WRITING_THINKING_MODE : env.DEEPSEEK_THINKING_MODE,
    ...(stage === 'generation' ? {reasoningEffort: env.DEEPSEEK_WRITING_REASONING_EFFORT} : {}),
    contextWindowTokens:env.V5_CONTEXT_WINDOW_TOKENS}
  const components = stage === 'extraction' ? ['P01','P01R'] : stage === 'matching' ? ['P02','P02R','P03','P03R']
    : stage === 'interview' ? ['P10','P10R'] : []
  const prompts = stage === 'generation'
    ? {P06C_ENTRY: variants.P06C_ENTRY}
    : Object.fromEntries(components.map(id => [id, versions[id] ?? null]))
  return createCanonicalDigest({stage,contract: `resume-${stage}-artifact-v1`,provider,
    prompts,
    ...(stage === 'matching' ? {variants: {P03: variants.P03_TARGETED,P03R: variants.P03R_TARGETED}} : {}),
    ...(stage === 'extraction' ? {chunkPlan: RESUME_EXTRACTION_CHUNK_PLAN_VERSION,structure: 'source-structure-v2',sourceIdentity: 'explicit-source-project-parent-v2'} : {}),
    ...(stage === 'matching' ? {targeting: 'job-targeted-v2',requirementScope:'field-assertion-specialty-ownership-v9',projection:'condition-semantics-partial-narrative-recovery-v6',judgment: 'requirement-judgment-v2',score: 'match-score-v3',action: 'resume-action-plan-v1',transportBudget:'schema-scoped-deadline-preflight-v3'} : {}),
    ...(stage === 'interview' ? {resultEvidence: 'literal-completed-clause-quantity-tail-v3',deliveredEvidence:'artifact-claim-closure-v1',preparationTopics:'delivered-topics-only-v3',presentation:'interview-presentation-v1',requirementLinks:'explicit-story-evidence-v2',revisionFacts:'user-fact-snapshot-v1'} : {}),
    ...(stage === 'generation' ? {writer: ENTRY_WRITING_POLICY,skeleton: SKELETON_POLICY_VERSION,
      document: 'resume-completion-v4',
      writingCompiler: implementationVersions.writingCompiler ?? WRITING_COMPILER_VERSION,
      informationRouting:'assertion-routing-v1',hintPolicy:'single-sentence-source-context-v3',skillDimensionsPolicy:'fixed-source-complete-dimension-v1',
      skillCasePolicy:'same-source-evidence-projection-v3',receiptPolicy:'strict-transport-receipt-quarantine-v3',
      coveragePolicy:'server-owned-ancillary-v1',numericPolicy:'explicit-version-connector-v2',
      layoutPolicy: implementationVersions.entryLayout ?? ENTRY_LAYOUT_VERSION,actionBinding:'scoped-multi-unit-v4',
      details: 'role-linked-gap-relevance-v10',recovery: 'segment-local-body-evidence-v9',
      selection:'core-focus-project-protection-v1',budget:'layered-business-reserve-v1',entryFocus:'primary-plus-secondary-v1',structureManifest: 'resume-structure-basis-v1',delivery: 'six-gates-v1'} : {})})
}
export function resumeStageCacheKey(stage: ResumeCachedStage, owner: string, dependency: unknown) {
  return createCanonicalDigest({version: 'resume-stage-cache-v1',stage,owner,fingerprint: resumeStageFingerprint(stage),dependency})
}

/** Guest jobs persist as guest:<session>; caches keyed by auth.users UUID must treat both forms as guest. */
export function isGuestOwner(owner: string | null | undefined): boolean {
  return owner === 'guest' || Boolean(owner?.startsWith('guest:'))
}
