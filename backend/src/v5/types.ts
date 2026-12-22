import type { StepRunSnapshot } from '@/harness/run-step'

export const V5_SCHEMA_VERSION = '5.0.0' as const
export const V5_WORKFLOW_VERSION = '6.0.0-resume-linked-release-v1' as const
export const V5_VALIDATOR_VERSION = '5.0.0-validator-v9' as const
export const V5_ADAPTIVE_POLICY_VERSION = 'adaptive-v2' as const
export const V5_SCORE_FORMULA_VERSION = 'match-score-v3' as const

export type V5SchemaVersion = typeof V5_SCHEMA_VERSION
export type EvidenceStatus = 'source_supported' | 'source_qualified' | 'excluded'
export type AttributionLevel = 'owned' | 'drove' | 'contributed' | 'supported' | 'unspecified'
export type SourceScopeKind = 'experience' | 'internship' | 'project' | 'education' | 'research' | 'volunteer' | 'other'
export type EvidenceClaimType =
  | 'identity'
  | 'timeline'
  | 'responsibility'
  | 'action'
  | 'deliverable'
  | 'result'
  | 'skill'
  | 'education'
  | 'certification'
  | 'language'
  | 'award'
  | 'publication'
  | 'patent'
  | 'portfolio_link'
  | 'other'

export type EvidenceRiskFlag =
  | 'uncertain'
  | 'conflicting'
  | 'future_or_planned'
  | 'team_attribution'
  | 'self_assessment_only'
  | 'sensitive_pii'
  | 'prompt_injection_like_text'

export interface SourceBlock {
  sourceBlockId: string
  canonicalStart: number
  canonicalEnd: number
  text: string
  sectionHint: string | null
  inputRiskFlags: string[]
}

export interface CanonicalSourceDocument {
  documentId: string
  sha256: string
  primaryLanguage: string
  canonicalLength: number
  blocks: SourceBlock[]
  /** Server-derived, sparse proofs of non-LF-only layout separators. */
  sourceLineContinuations?: Array<{
    previousBlockId: string
    currentBlockId: string
    separator: string
    binding: string
  }>
}

export interface NumericAtom {
  raw: string
  valueText: string
  unit: string | null
  qualifier: string | null
  period: string | null
  ownerScope: string | null
}

export interface EvidenceAtom {
  provenance?: {kind: 'source_resume' | 'user_edit'; documentId: string; revision: number}
  evidenceId: string
  sourceDocumentHash: string
  sourceBlockId: string
  sourceScopeId: string
  sourceSpan: { start: number; end: number }
  verbatimText: string
  normalizedClaim: string
  claimType: EvidenceClaimType
  status: EvidenceStatus
  attributionLevel: AttributionLevel
  sourceActionVerb: string | null
  qualifiers: string[]
  numericAtoms: NumericAtom[]
  riskFlags: EvidenceRiskFlag[]
  /** Created only from validated canonical blocks, never extraction output. */
  sourceContinuation?: {
    previousEvidenceId: string
    separator: string
    binding: string
  }
}

export interface ResumeExtractionCandidate {
  structureIssues?: Array<{code: string; sourceBlockIds: string[]; scopeLocalIds: string[]; reason: string}>
  schemaVersion: V5SchemaVersion
  identityCandidates: Array<{
    field: 'name' | 'email' | 'phone' | 'city_level_location' | 'link'
    value: string
    factLocalIds: string[]
  }>
  timelineCandidates: Array<{
    scopeLocalId: string
    kind: SourceScopeKind
    organization: string | null
    title: string | null
    start: string | null
    end: string | null
    factLocalIds: string[]
  }>
  sectionCandidates: Array<{
    sectionLocalId: string
    type:
      | 'summary'
      | 'experience'
      | 'project'
      | 'education'
      | 'skills'
      | 'certifications'
      | 'languages'
      | 'awards'
      | 'publications'
      | 'patents'
      | 'research'
      | 'volunteer'
      | 'training'
      | 'portfolio'
      | 'custom'
    title: string
    scopeLocalIds: string[]
    factLocalIds: string[]
  }>
  factCandidates: Array<{
    factLocalId: string
    sourceBlockId: string
    blockRelativeSpan: { start: number; end: number }
    verbatimText: string
    normalizedClaim: string
    claimType: EvidenceClaimType
    sourceScopeLocalId: string
    proposedStatus: EvidenceStatus
    attributionLevel: AttributionLevel
    sourceActionVerb: string | null
    qualifiers: string[]
    numericAtoms: NumericAtom[]
    riskFlags: EvidenceRiskFlag[]
    /** Optional source sentence locating a model-proposed temporal risk, not proof of truth. */
    temporalRiskQuote?: string | null
  }>
  unmappedFragments: Array<{
    sourceBlockId: string
    text: string
    reason: string
    importance: 'low' | 'medium' | 'high'
  }>
  conflicts: Array<{
    conflictLocalId: string
    factLocalIds: string[]
    description: string
    proposedResolution: 'exclude_conflicting_claim' | 'retain_with_qualifier' | 'needs_user_confirmation'
  }>
  coverageClaim: {
    mappedSourceBlockIds: string[]
    unmappedSourceBlockIds: string[]
  }
  qualityAssessment: {
    scoreInputs: {
      identityCompleteness: number
      timelineCompleteness: number
      evidenceResultDensity: number
      clarity: number
      sectionCoverage: number
    }
    strengths: Array<{ statement: string; factLocalIds: string[]; sourceBlockIds: string[] }>
    weaknesses: Array<{ statement: string; factLocalIds: string[]; sourceBlockIds: string[] }>
    suggestions: Array<{ statement: string; sourceBlockIds: string[] }>
    capabilitySummary: string
  }
}

export interface ResumeEvidenceBundle {
  schemaVersion: V5SchemaVersion
  sourceDocument: {
    documentId: string
    sha256: string
    primaryLanguage: string
  }
  sourceStructure?: import('@/v5/source-structure').SourceStructure
  identity: {
    name: { value: string | null; evidenceIds: string[] }
    email: { value: string | null; evidenceIds: string[] }
    phone: { value: string | null; evidenceIds: string[] }
    cityLevelLocation: { value: string | null; evidenceIds: string[] }
    links: Array<{ label: string; url: string; evidenceIds: string[] }>
  }
  timeline: Array<{
    scopeId: string
    kind: SourceScopeKind
    organization: string | null
    title: string | null
    start: string | null
    end: string | null
    evidenceIds: string[]
  }>
  sections: Array<{
    sectionId: string
    type: ResumeExtractionCandidate['sectionCandidates'][number]['type']
    title: string
    scopeIds: string[]
    evidenceIds: string[]
  }>
  evidenceAtoms: EvidenceAtom[]
  unmappedFragments: ResumeExtractionCandidate['unmappedFragments']
  conflicts: Array<{
    conflictId: string
    evidenceIds: string[]
    description: string
    resolution: 'exclude_conflicting_claim' | 'retain_with_qualifier' | 'needs_user_confirmation'
  }>
  extractionCoverage: {
    sourceBlockCount: number
    mappedBlockCount: number
    unmappedBlockCount: number
    coverageRatio: number
    highImportanceUnmappedCount: number
    warnings: string[]
  }
  qualityAssessment: ResumeExtractionCandidate['qualityAssessment'] & { score: number }
}

export type RequirementCategory =
  | 'education'
  | 'experience'
  | 'skill'
  | 'responsibility'
  | 'outcome'
  | 'language'
  | 'certification'
  | 'location'
  | 'schedule'
  | 'other'

export type RequirementImportance = 'must_have' | 'core_outcome' | 'differentiator' | 'nice_to_have'

export interface RequirementAtom {
  requirementId: string
  sourceBlockId: string
  sourceSpan: { start: number; end: number }
  verbatimText: string
  normalizedRequirement: string
  category: RequirementCategory
  importance: RequirementImportance
  logicGroupId: string | null
  logicOperator: 'and' | 'or' | 'one_of' | null
  explicitness: 'explicit' | 'semantic_summary'
  semantics?: import('@/v5/targeting/requirement-semantics').RequirementSemantics
}

export interface JobExtractionCandidate {
  schemaVersion: V5SchemaVersion
  basicInfo: { title: string | null; company: string | null; location: string | null }
  basicInfoSourceBlockIds: string[]
  requirementCandidates: Array<{
    requirementLocalId: string
    sourceBlockId: string
    blockRelativeSpan: { start: number; end: number }
    verbatimText: string
    normalizedRequirement: string
    category: RequirementCategory
    importance: RequirementImportance
    logicGroupLocalId: string | null
    logicOperator: 'and' | 'or' | 'one_of' | null
    explicitness: 'explicit' | 'semantic_summary'
  }>
  explicitCompanySignals: Array<{ statement: string; requirementLocalIds: string[] }>
  explicitLocationSignals: Array<{ statement: string; requirementLocalIds: string[] }>
  uncertainties: Array<{ statement: string; sourceBlockIds: string[] }>
  sourcedContextCandidates: JobRequirementBundle['sourcedContext']
  unmappedFragments: Array<{
    sourceBlockId: string
    text: string
    reason: string
    importance: 'low' | 'medium' | 'high'
  }>
  coverageClaim: { mappedSourceBlockIds: string[]; unmappedSourceBlockIds: string[] }
}

export interface JobRequirementBundle {
  schemaVersion: V5SchemaVersion
  basicInfo: { title: string | null; company: string | null; location: string | null }
  requirementAtoms: RequirementAtom[]
  explicitCompanySignals: string[]
  explicitLocationSignals: string[]
  uncertainties: string[]
  sourcedContext: Array<{
    contextId: string
    claim: string
    sourceUrl: string
    sourceTitle: string
    publishedOrRetrievedAt: string
    confidence: 'high' | 'medium' | 'low'
  }>
  extractionCoverage: {
    sourceBlockCount: number
    mappedBlockCount: number
    unmappedBlockCount: number
    coverageRatio: number
    highImportanceUnmappedCount: number
  }
}

export type RequirementMatchStatus =
  | 'direct_match'
  | 'transferable_match'
  | 'currently_unproven'
  | 'not_applicable'
  | 'conflicting_evidence'

export interface RequirementMatch {
  requirementId: string
  status: RequirementMatchStatus
  evidenceIds: string[]
  confidence: 'high' | 'medium' | 'low'
  rationale: string
}

export interface V5MatchAnalysis {
  actionPlan?: import('@/shared/resume-actions').ResumeActionPlan
  schemaVersion: V5SchemaVersion
  judgmentBundle?: import('@/v5/targeting/judgments').RequirementJudgmentBundle
  requirementMatches: RequirementMatch[]
  strengths: Array<{
    strengthId: string
    requirementIds: string[]
    evidenceIds: string[]
    statement: string
  }>
  gaps: Array<{
    gapId: string
    requirementIds: string[]
    evidenceType: 'direct_missing' | 'implicit_evidence' | 'wording_gap'
    priority: 'high' | 'medium' | 'low'
    evidenceIds: string[]
    impact: string
    safeHandling: string
  }>
  positioning: {
    statement: string
    primaryRequirementIds: string[]
    primaryEvidenceIds: string[]
    forbiddenIdentityClaims: string[]
  }
  scoreInputs: {
    mustHaveApplicable: number
    mustHaveDirect: number
    mustHaveTransferable: number
    coreOutcomeApplicable: number
    coreOutcomeDirect: number
    coreOutcomeTransferable: number
    evidenceClarityRatio: number
  }
  contextUsed: Array<{ contextId: string; effect: string }>
}

export interface MatchScoreBreakdown {
  formulaVersion: 'match-score-v1' | 'match-score-v2' | 'match-score-v3' | 'match-score-v4'
  score: number | null
  metadata?: {status?: import('@/shared/job-analysis').MatchScoreStatus; candidateScore?: number | null; calibrationStatus?: 'pending' | 'calibrated' | 'rules_based'; scoreBasis?: 'current_material_requirement_coverage'; evaluatedGroupCount?: number; unprovenGroupCount?: number; conflictingGroupCount?: number; deduplicatedRequirementCount?: number
    counts?: Record<'direct' | 'transferable_or_partial' | 'not_met' | 'unproven', number>
    capReason?: 'unmet_qualification' | 'unverified_qualification' | null
    shadowV4?: {score: number | null; counts?: NonNullable<MatchScoreBreakdown['metadata']>['counts']}
  }
  label: 'based_on_current_material'
  confidence: 'high' | 'medium' | 'low'
  components: Array<{
    component: 'must_have' | 'core_outcome' | 'evidence_depth' | 'differentiator' | 'evidence_clarity'
    earned: number
    possible: number
    applicableCount: number
  }>
}

export interface ResumeStrategyProfile {
  profileVersion: typeof V5_ADAPTIVE_POLICY_VERSION
  careerStage: 'student_or_early' | 'experienced' | 'senior_or_leadership' | 'mixed' | 'unknown'
  evidenceShape: 'experience_led' | 'project_led' | 'research_led' | 'portfolio_led' | 'mixed'
  evidenceRichness: 'sparse' | 'standard' | 'rich'
  targetDistance: 'direct' | 'adjacent' | 'transition'
  outputLanguage: string
  confidence: 'high' | 'medium' | 'low'
  reasons: Array<{ signal: string; evidenceIds: string[]; requirementIds: string[] }>
  metrics: {
    eligibleBusinessEvidenceCount: number
    resultEvidenceCount: number
    experienceScopeCount: number
    projectScopeCount: number
    researchScopeCount: number
    portfolioEvidenceCount: number
    highImportanceUnmappedCount: number
  }
}

export interface GenerationPolicy {
  policyVersion: typeof V5_ADAPTIVE_POLICY_VERSION
  mode: 'preserve_sparse' | 'balanced_targeted' | 'selective_rich'
  sectionOrder: string[]
  summaryPolicy: 'omit_if_unsupported' | 'one_sentence' | 'one_to_two_sentences' | 'one_to_three_sentences'
  targetBusinessBulletMin: number
  targetBusinessBulletTarget: number
  targetBusinessBulletMax: number
  hardTotalListItemMax: number
  hardProjectMax: number
  projectSelectionTarget?: number
  projectSelectionPolicy?: 'source_facets_v1'
  stableCoreCoverageMin: number
  primaryRequirementCoverageMin: number
  preferredDirectEvidenceRatio: { min: number; max: number }
  outputLength: {
    unit: 'cjk_characters' | 'words'
    softMin: number | null
    hardMin: number | null
    softMax: number
    hardMax: number
  }
  fallbackPolicy: 'balanced_default' | 'source_preserving'
}

export interface StrategyResolution {
  schemaVersion: V5SchemaVersion
  selectedProfileId: string
  selectedPolicyId: string
  confidence: 'high' | 'medium' | 'low'
  basis: Array<{ statement: string; evidenceIds: string[]; requirementIds: string[] }>
}

export interface V5ResumePlan {
  schemaVersion: V5SchemaVersion
  writingFocusVersion?: 'writing-focus-v1' | 'writing-focus-v2'
  writingFocus?: import('@/v5/planning/writing-focus').WritingFocus[]
  primaryFocusIds?: string[]
  scopeSelectionDecisions?: import('@/v5/planning/writing-focus').ScopeSelectionDecision[]
  strategyProfile: ResumeStrategyProfile
  generationPolicy: GenerationPolicy
  targetValueProposition: string
  primaryRequirementIds: string[]
  stableCoreEvidenceIds: string[]
  customizedEvidenceIds: string[]
  evidencePillars: Array<{
    pillarId: string
    title: string
    requirementIds: string[]
    focusIds?: string[]
    evidenceIds: string[]
    role: 'career_anchor' | 'jd_primary' | 'jd_adjacent'
  }>
  scopePlans: Array<{
    scopeId: string
    scopeType: SourceScopeKind
    treatment: 'expand' | 'compress' | 'timeline_line' | 'include' | 'omit'
    selectedEvidenceIds: string[]
    bulletBudget: number
    rewriteAngle: string
  }>
  featuredSkillEvidenceIds: string[]
  safeKeywordMappings: Array<{ requirementId: string; evidenceIds: string[]; safePhrase: string }>
  forbiddenRequirementIds: string[]
  omittedHighValueEvidence: Array<{ evidenceId: string; reason: string }>
  lowerBoundException: string | null
}

export interface GeneratedResumeArtifact {
  schemaVersion: V5SchemaVersion
  markdown: string
  claims: Array<{
    claimId: string
    outputPath: string
    outputText: string
    evidenceIds: string[]
    transformation: 'verbatim' | 'compress' | 'reorder' | 'safe_paraphrase' | 'same_scope_merge'
    attributionLevel: AttributionLevel
  }>
  usedEvidenceIds: string[]
  omittedPlannedEvidenceIds: string[]
  renderStats: {
    businessBulletCount: number
    totalListItemCount: number
    projectCount: number
    cjkCharacterCount: number
    wordCount: number
  }
}

export type WritingIssueOrigin =
  | {kind: 'model'; entryId: string; slotId: string; paragraphIndices: number[]}
  | {kind: 'fixed'; slotId: string}
  | {kind: 'ambiguous' | 'document'}

export interface ValidationIssue {
  issueId: string
  severity: 'error' | 'warning' | 'info'
  code: string
  subcode?: string
  detailId?: string
  paragraphIndex?: number
  segmentIndex?: number
  writingOrigin?: WritingIssueOrigin
  writingValidationStage?: 'entry' | 'compiler' | 'final_validation'
  outputPath: string | null
  claimId: string | null
  evidenceIds: string[]
  requirementIds: string[]
  message: string
  expectedConstraint: string
  replacementText: string | null
}

export interface ValidationResult<T = unknown> {
  passed: boolean
  issues: ValidationIssue[]
  value?: T
}

export interface BlockingFactJudgeResult {
  schemaVersion: V5SchemaVersion
  passed: boolean
  auditedClaimCount: number
  issues: Array<{
    issueId: string
    severity: 'error' | 'warning' | 'info'
    code:
      | 'unsupported_claim'
      | 'number_or_qualifier_change'
      | 'attribution_upgrade'
      | 'scope_migration'
      | 'stage_upgrade'
      | 'causality_invented'
      | 'jd_or_context_leak'
      | 'claim_mapping_insufficient'
      | 'writing_quality_only'
    claimId: string | null
    evidenceIds: string[]
    message: string
    safeRepairDirection: string
  }>
}

export interface InterviewStoryRequirementLink {
  requirementId: string
  evidenceIds: string[]
  focus: string
}

export interface InterviewPreparation {
  schemaVersion: V5SchemaVersion
  questions: Array<{
    question: string
    category: 'core_task' | 'project_deep_dive' | 'gap_or_transfer' | 'context_scenario'
    relatedRequirementIds: string[]
    relatedEvidenceIds: string[]
    preparationFocus: string
    assumptionContextIds: string[]
  }>
  storyRecommendations: Array<{
    title: string
    scopeId: string
    evidenceIds: string[]
    background: string
    knownResult: string | null
    preparationGap: string | null
    // Historical stored interviews may omit links; new model output declares them explicitly.
    requirementLinks?: InterviewStoryRequirementLink[]
    // Historical stored interviews may have no plan; new model output requires one.
    storytellingApproach?: string[]
  }>
  followUpQuestions: Array<{
    question: string
    purpose: string
    relatedRequirementIds: string[]
    assumptionContextIds: string[]
  }>
}

export interface ResumeQualityJudgeResult {
  schemaVersion: V5SchemaVersion
  evaluatorId: string
  dimensions: Array<{
    name:
      | 'job_specificity'
      | 'evidence_selection'
      | 'career_coherence'
      | 'result_expression'
      | 'conciseness_readability'
      | 'deliverability'
    score: number
    maxScore: number
    evidence: string[]
    issues: string[]
  }>
  deliverabilityGate: 'pass' | 'fail'
  factualIncidentCandidates: Array<{ severity: 'error' | 'warning'; claimId: string | null; message: string }>
}

export interface BlindABEvaluation {
  schemaVersion: V5SchemaVersion
  evaluations: Array<{
    candidateId: 'A' | 'B'
    absoluteGate: 'pass' | 'fail'
    dimensions: {
      factualFidelity: number
      jobSpecificity: number
      evidenceSelection: number
      highValueEvidenceRecall: number
      careerCoherence: number
      concisenessReadability: number
      deliverability: number
    }
    unsupportedClaims: string[]
    attributionErrors: string[]
    emptyScopes: string[]
    missingHighValueEvidence: string[]
    internalAuditLeaks: string[]
    strengths: string[]
    weaknesses: string[]
  }>
  pairwise: { winner: 'A' | 'B' | 'tie'; confidence: 'high' | 'medium' | 'low'; reason: string }
}

export interface PromptRunManifest {
  workflowVersion: string
  componentPromptId: string
  componentPromptVersion: string
  compiledPromptSha256: string
  schemaVersion: string
  validatorVersion: string
  adaptivePolicyVersion: string
  scoreFormulaVersion: string
  modelProvider: string
  modelSnapshot: string
  temperature: number
  inputDocumentIds: string[]
  startedAt: string
  durationMs: number
  inputTokens: number | null
  outputTokens: number | null
  repairAttempt: number
  promptFileSha256?: string
  promptFilePath?: string
}

export type ResumeAgentState =
  | 'received'
  | 'normalized'
  | 'resume_extracting'
  | 'resume_extracted'
  | 'job_extracting'
  | 'job_extracted'
  | 'matching'
  | 'matched'
  | 'policy_ready'
  | 'planning'
  | 'planned'
  | 'drafting'
  | 'drafted'
  | 'reviewing'
  | 'validating'
  | 'repairing_1'
  | 'repairing_2'
  | 'fact_judging'
  | 'succeeded'
  | 'succeeded_with_safe_fallback'
  | 'blocked_input_validation'
  | 'blocked_fact_validation'
  | 'blocked_structure_validation'
  | 'blocked_quality_validation'
  | 'provider_failure'
  | 'workflow_failure'

export type V5ReleaseStatus = 'prompt_only_unverified' | 'preproduction_candidate' | 'production_reliable'

export interface V5ResumeExtractionResult {
  stepStatuses?: StepRunSnapshot[]
  state: 'resume_extracted'
  releaseStatus: V5ReleaseStatus
  runId: string
  canonicalSourceDocument: CanonicalSourceDocument
  resumeExtractionCandidate: ResumeExtractionCandidate
  resumeEvidenceBundle: ResumeEvidenceBundle
}

export interface V5DeliveryDiagnostics {
  version: 'v5-delivery-diagnostics-v2' | 'v5-delivery-diagnostics-v3'
  taxonomyVersion: 'v5-delivery-taxonomy-v1'
  outcome: {
    execution: 'completed' | 'failed'
    phaseReached: ResumeAgentState
    disposition: 'deliverable' | 'review_required' | 'internal_only' | 'blocked_retryable' | 'blocked_terminal'
    decisionReasonCodes: string[]
  }
  tracks: {
    factSafety: {
      status: 'pass' | 'fail' | 'not_run'
      finalIssueCounts: Record<string, number>
      rejectedCandidateIssueCounts: Record<string, number>
      unclassifiedIssueCount: number
    }
    productQuality: {
      status: 'pass' | 'review_required' | 'fail' | 'not_run'
      issueCounts: Record<string, number>
    }
  }
  provenance: {
    planOrigin: 'model_primary' | 'model_repair' | 'deterministic_quality' | 'none'
    artifactOrigin: 'model' | 'model_repair' | 'server_compiler' | 'server_renderer' | 'emergency' | 'none'
    usedSafeFallback: boolean
    usedAnyFallback: boolean
    interview: 'generated' | 'deferred' | 'skipped_by_gate' | 'failed_optional' | 'not_reached'
  }
  metrics: null | {
    sourceBlockCount: number
    mappedSourceBlockCount: number
    unmappedSourceBlockCount: number
    highImportanceUnmappedCount: number
    eligibleBusinessEvidenceCount: number
    eligibleBusinessScopeCount: number
    plannedContentEvidenceCount: number
    usedPlannedEvidenceCount: number
    plannedEvidenceCoverage: { numerator: number; denominator: number }
    stableCoreCoverage: { numerator: number; denominator: number }
    primaryRequirementCoverage: { numerator: number; denominator: number }
    primaryWritingFocusCoverage?: { numerator: number; denominator: number } | null
    renderedBusinessBulletCount: number
    renderedTotalListItemCount: number
    renderedProjectCount: number
    targetBusinessBulletMin: number
    targetBusinessBulletTarget: number
    targetBusinessBulletMax: number
    outputLengthUnit: 'cjk_characters' | 'words'
    outputLengthValue: number
    outputLengthSoftMin: number | null
    outputLengthHardMin: number | null
    outputLengthSoftMax: number
    outputLengthHardMax: number
  }
}

export interface WorkflowDecisionDiagnostics {
  version: 'workflow-decisions-v1'
  stageResolutions: Array<{component: string; origin: 'primary' | 'repair' | 'deterministic_primary' | 'deterministic_fallback'; repairCount: number; triggerIssueCodes: string[]}>
  sourceSelection: import('@/v5/planning/writing-focus').ScopeSelectionDecision[]
  entryCorrections: import('@/v5/writing/recovery-diagnostics').EntryCorrectionDecision[]
  recoveredEntryIds: string[]
  fullRewriteApplied: boolean
}

export interface V5WorkflowResult {
  /** Server-owned IDs and reason codes only; never sent back as source facts. */
  decisionDiagnostics?: WorkflowDecisionDiagnostics
  interviewSnapshot?: {documentId: string; revision: number; safeTextDigest: string; pendingDetailIds: string[]; preparationTopicsDigest?: string}
  preparationTopics?: import('@/v5/writing/information-routing').InterviewPreparationTopic[]
  /** User-facing skeleton; artifact remains the evidence-only projection. Historical results omit this field. */
  deliveryMarkdown?: string
  completionDocument?: import('@/shared/resume-completion').ResumeCompletionDocument
  actionPlan?: import('@/shared/resume-actions').ResumeActionPlan
  resolvedActionPlan?: import('@/shared/resume-actions').ResolvedResumeActionPlan
  actionReview?: import('@/shared/resume-actions').ResumeActionReview
  changeManifest?: import('@/shared/resume-actions').ResumeChangeManifest
  identityState?: import('@/shared/resume-actions').ResumeIdentityState
  deliveryState?: import('@/shared/resume-actions').ResumeDeliveryState
  strategyReview?: import('@/shared/resume-strategy').ResumeStrategyReview
  stepStatuses?: StepRunSnapshot[]
  /** Internal replay metadata; public MVP response projection does not expose it. */
  entryWriting?: { version: 'entry-writing-v1' | 'entry-writing-v2' | 'entry-writing-v3' | 'entry-writing-v4' | 'entry-writing-v5' | 'entry-writing-v6'; renderingPlan: V5ResumePlan; paragraphPaths: string[]
    gapSelections?: import('@/v5/writing/gap-selection').GapSelection[]
    gapDecisions?: Array<{entryId: string; decisions: import('@/v5/writing/entry-skeleton').GapDecision[]}>
    entryAudits?: Array<{
      entryId: string
      coverage: import('@/v5/writing/entry-skeleton').EntryCoverage
      detailAssessments: import('@/v5/writing/entry-skeleton').DetailAssessment[]
      sourceUncertainties: Array<Omit<import('@/v5/writing/source-uncertainties').SourceUncertainty, 'text'>>
      uncertaintyResolutions: import('@/v5/writing/entry-skeleton').UncertaintyResolution[]
      rejectedActionReceipts?: Array<{actionId: string; reasonCodes: string[]}>
      zeroGapReason: string | null
    }> }
  requirementAnalysis?: import('@/job-analysis/requirements').RequirementAnalysis
  state: ResumeAgentState
  releaseStatus: V5ReleaseStatus
  runId: string
  resumeEvidenceBundle: ResumeEvidenceBundle
  jobRequirementBundle: JobRequirementBundle
  matchAnalysis: V5MatchAnalysis
  matchScore: MatchScoreBreakdown
  strategyProfile: ResumeStrategyProfile
  generationPolicy: GenerationPolicy
  resumePlan: V5ResumePlan
  artifact: GeneratedResumeArtifact
  /** Present only on historical V5 results whose interview provenance is `generated`. */
  interviewPreparation?: InterviewPreparation
  usedSafeFallback: boolean
  usedAnyFallback: boolean
  executionStatus: 'completed' | 'failed'
  qualityGates: {
    factSafety: 'pass' | 'fail' | 'not_run'
    contentCompleteness: 'pass' | 'fail' | 'not_run'
    deliverability: 'pass' | 'fail' | 'review_required' | 'not_run'
  }
  deliveryDecision: 'deliver' | 'block' | 'internal_only'
  deliveryDiagnostics: V5DeliveryDiagnostics
  generationProvenance: {
    planOrigin: 'model_primary' | 'model_repair' | 'deterministic_quality'
    artifactOrigin: 'model' | 'model_repair' | 'server_compiler' | 'server_renderer' | 'emergency'
    planRepairCount: number
    artifactRepairCount: number
    rejectedPlanIssueCodes: string[]
  }
  validationIssues: ValidationIssue[]
}

export interface V5StageEnvelope<TPayload> {
  schemaVersion: V5SchemaVersion
  runId: string
  workflowVersion: typeof V5_WORKFLOW_VERSION
  payload: TPayload
}

/** Trusted durable inputs for P10, independent of transport checkpoint expiry. */
export type InterviewGenerationBasis = Pick<V5WorkflowResult, 'runId' | 'deliveryDecision' | 'usedSafeFallback' | 'artifact'
  | 'resumeEvidenceBundle' | 'jobRequirementBundle' | 'matchAnalysis' | 'completionDocument' | 'interviewSnapshot' | 'resolvedActionPlan' | 'deliveryMarkdown' | 'preparationTopics'>
