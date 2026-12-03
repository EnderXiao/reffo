import type {ResumeStrategyReview} from '@/shared/resume-strategy'
import type {ResumeCompletionDocument} from '@/shared/resume-completion'
import type {ResumeActionPlan, ResolvedResumeActionPlan, ResumeActionReview, ResumeChangeManifest, ResumeIdentityState, ResumeDeliveryState} from '@/shared/resume-actions'
export type {ResumeStrategyReview, ResumeStrategyOutcome, ResumeStrategyReference} from '@/shared/resume-strategy'

// 类型定义

// ============ 历史记录 ============

export interface ResultSessionContext {
  company: string;
  position: string;
  location?: string;
  resumeContent: string;
  jdContent: string;
  presetJdId?: string;
  recommendationOptionToken?: string;
  jdParseId?: string;
  resumeParseId?: string;
}

export type ResultStepStatus = 'pending' | 'generating' | 'done' | 'failed';

export interface ResultSessionProgress {
  analysis: ResultStepStatus;
  matching: ResultStepStatus;
  optimized: ResultStepStatus;
  interview?: ResultStepStatus;
}

export interface ResumeInterviewTask {
  status: 'pending' | 'done' | 'failed' | 'stale';
}

export interface ResumeHistory {
  id: string;
  position: string; // 岗位名称
  company: string; // 公司名称
  name: string; // 姓名
  createdAt: string; // 创建时间（主成就日期）
  updatedAt?: string; // 后端更新时间，旧的本地快照可能没有
  qualityScore: number; // 质量评分 0-100
  matchScore: number | null; // 匹配度 0-100
  tags: string[]; // 标签（技能、领域等）
  resumeContent: string; // 原始简历内容
  jdContent: string; // JD 内容
  optimizedContent: string; // 优化后的简历
  optimizationSuggestions?: string[]; // 后端返回的岗位匹配优化建议
  changesSummary?: string[]; // 后端返回的简历改写摘要
  processResult?: Partial<ProcessResult>; // 生成结果快照，后台任务可能只包含已完成阶段
  resultContext?: ResultSessionContext; // 生成上下文，用于结果页继续保存/编辑
  progress?: ResultSessionProgress; // 结果生成进度快照
  interviewTask?: ResumeInterviewTask;
  cardColor?: string; // 卡片背景色
  cardPattern?: string; // 卡片图案类型
  completionCommit?: {commitId: string; expectedDocument?: {documentId: string; revision: number; resolvedDigest?: string}};
  commitAck?: {commit_id: string; document_id: string; revision: number; resolved_digest?: string};
}

export interface ResumeHistorySummary {
  id: string;
  position: string;
  company: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  qualityScore: number;
  matchScore: number | null;
  tags: string[];
  location: string;
  strategyBody: string;
  strategyTitle?: string;
  cardColor?: string;
  cardPattern?: string;
}

// ============ API 响应 ============

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}

// ============ 简历分析 ============

export interface ResumeAnalysis {
  quality_score: number;
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
  capability_summary: string;
  structured_resume: StructuredResume;
}

export interface StructuredResume {
  personal_info: PersonalInfo;
  education: Education[];
  experience: WorkExperience[];
  projects: Project[];
  skills: Skills;
}

export interface PersonalInfo {
  name: string;
  contact?: string;
  email?: string;
  phone?: string;
  location?: string;
  current_position?: string;
  github?: string;
  linkedin?: string;
}

export interface Education {
  school: string;
  degree: string;
  major: string;
  time_range?: string;
  start_date?: string;
  end_date?: string;
  gpa?: string;
  achievements?: string[];
}

export interface WorkExperience {
  company: string;
  position: string;
  time_range?: string;
  start_date?: string;
  end_date?: string;
  responsibilities: string[];
  achievements: string[];
}

export interface Project {
  name: string;
  description: string;
  tech_stack: string[];
  role: string;
  achievements: string[];
  url?: string;
}

export interface Skills {
  hard_skills: string[];
  soft_skills: string[];
  languages?: string[];
  certifications?: string[];
}

// ============ 匹配结果 ============

export type ContextConfidence = 'high' | 'medium' | 'low' | 'unknown';

export interface JobDescriptionStructure {
  requirement_sources?: Array<{requirement_id: string; source_quote: string; source_span: {start: number; end: number}; source_block_id: string}>;
  basic_info: {
    title: string;
    company?: string;
    location?: string;
  };
  hard_requirements: {
    education?: string;
    experience_years?: string;
    required_skills: string[];
  };
  responsibilities: string[];
  tasks: string[];
  soft_skills: string[];
  nice_to_have: string[];
  requirement_hierarchy?: {
    must_have: string[];
    core_outcomes: string[];
    differentiators: string[];
  };
  company_context?: {
    explicit_signals: string[];
    inferred_talent_preferences: string[];
    inference_basis: string[];
    confidence: ContextConfidence;
  };
  location_context?: {
    explicit_signals: string[];
    inferred_role_implications: string[];
    inference_basis: string[];
    confidence: ContextConfidence;
  };
  uncertainties?: string[];
}

export type WeaknessEvidenceType = 'direct_missing' | 'implicit_evidence' | 'wording_gap';
export type MatchGapPriority = 'high' | 'medium' | 'low';

export interface MatchWeaknessDetail {
  id?: string;
  priority?: MatchGapPriority;
  is_required?: boolean;
  weakness: string;
  evidence_type: WeaknessEvidenceType;
  jd_requirement?: string;
  evidence: string;
  impact?: string;
  suggestion: string;
}

export interface MatchOptimizationExample {
  source_path: string;
  source_quote: string;
  optimized_content: string;
}

export interface MatchOptimizationStrategyDetail {
  id: string;
  related_gap_ids: string[];
  strategy_point: string;
  rationale: string;
  optimization_example: MatchOptimizationExample;
}

export interface MatchingResult {
  requirement_analysis?: import('./requirement-analysis').RequirementAnalysis;
  match_score: number | null;
  score_formula_version?: string;
  score_calibration_status?: 'pending' | 'calibrated' | 'rules_based';
  score_basis?: 'current_material_requirement_coverage';
  score_status?: import('@/shared/job-analysis').MatchScoreStatus
  score_confidence?: 'high' | 'medium' | 'low';
  action_plan?: ResumeActionPlan;
  requirement_judgments?: RequirementJudgmentBundle;
  experience_duration?: ExperienceDuration;
  hard_requirements_match: HardRequirement[];
  skill_match: SkillMatch;
  experience_match: ExperienceMatch;
  optimization_suggestions: string[];
  strengths?: string[];
  weaknesses?: string[];
  weakness_details?: MatchWeaknessDetail[];
  optimization_strategy_details?: MatchOptimizationStrategyDetail[];
  soft_skills_match?: string;
  positioning_strategy?: string;
  context_fit?: {
    company_alignment: string;
    location_alignment: string;
    hypotheses_used: string[];
  };
  jd_structure?: JobDescriptionStructure;
}

export interface HardRequirement {
  requirement: string;
  matched: boolean | null;
  evidence?: string;
  suggestion?: string;
}

export interface SkillMatch {
  matched_skills: string[];
  missing_skills: string[];
  match_percentage: number | null;
  required_skill_checks?: Array<{
    requirement: string;
    status: 'matched' | 'missing' | 'unclear';
    evidence: string;
  }>;
}

export interface ExperienceMatch {
  years_required: number | null;
  years_actual: number | null;
  relevant_experience: string[];
  match_percentage: number | null;
}

// ============ 优化结果 ============

export interface OptimizedResume {
  optimized_resume: string;
  completion_document?: ResumeCompletionDocument;
  completion_edit?: import('@/shared/resume-completion').CompletionEditJournal;
  completion_context?: string;
  preparation_topics?: InterviewPreparationTopic[];
  changes_summary: string[];
  improvement_score: number | null;
  strategy_review?: ResumeStrategyReview;
  action_plan?: ResumeActionPlan;
  resolved_action_plan?: ResolvedResumeActionPlan;
  action_review?: ResumeActionReview;
  change_manifest?: ResumeChangeManifest;
  identity_state?: ResumeIdentityState;
  delivery_state?: ResumeDeliveryState;
}

export interface InterviewStoryRecommendation {
  story_id?: string;
  scope_id?: string;
  case_group_id?: string;
  source_references?: Array<{evidence_id: string; source_scope_id: string; source_quote: string; source_kind: 'source_resume' | 'user_fact'}>;
  related_requirement_ids?: string[];
  action_ids?: string[];
  title: string;
  background: string;
  result: string;
  storytelling_approach: string[];
}

export interface InterviewPreparationTopic {
  topicId: string;
  scopeId: string;
  caseGroupId?: string;
  subject: string;
  dimensions: string[];
  sourceEvidenceIds: string[];
  sourceSpans: Array<{sourceBlockId: string; start: number; end: number}>;
  requirementIds: string[];
  actionIds: string[];
  sourceAssertionStatus: 'recorded' | 'meaning_incomplete' | 'conflicted';
  sourceStatement: string;
  prompt: string;
  preparationFocus: string;
  userNotes?: Array<{detailId?: string; text: string; provenance?: unknown}>;
}

export interface InterviewPresentation {
  version: 'interview-presentation-v1';
  userFactSnapshot?: {documentId: string; revision: number; facts: Array<{evidenceId: string; sourceScopeId: string; sourceBlockId: string; text: string}>};
  basedOnDocument?: {documentId: string; revision: number; resolvedDigest?: string};
  questions: Array<{questionId: string; question: string; category: string; preparationFocus: string; sourceEvidenceIds: string[]; requirementIds: string[]; topics: InterviewPreparationTopic[]}>;
  stories: Array<{
    storyId: string;
    title: string;
    resultText?: string;
    scopeId: string;
    caseGroupId?: string;
    sourceGroups: Array<{sourceKind: 'source_resume' | 'user_fact'; label: string; stage?: string; evidenceIds: string[]; spans: Array<{start: number; end: number}>; paragraphs: string[]}>;
    jobReferences: Array<{requirementId: string; quote: string; focus?: string}>;
    topics: InterviewPreparationTopic[];
  }>;
}

export interface InterviewSuggestions {
  presentation?: InterviewPresentation;
  preparation_topics?: InterviewPreparationTopic[];
  based_on_document?: {documentId: string; revision: number; resolvedDigest?: string};
  questions: string[];
  story_recommendations: InterviewStoryRecommendation[];
  follow_up_questions: string[];
}

// ============ 完整处理结果 ============

export interface ProcessResult {
  analysis: ResumeAnalysis;
  matching: MatchingResult;
  optimized: OptimizedResume;
  interview: InterviewSuggestions;
}

export type SourceResumeSourceType = 'manual' | 'file';

export interface SourceResumeSummary {
  id: string;
  title: string;
  resumeMarkdown: string;
  sourceType: SourceResumeSourceType;
  parseId?: string | null;
  originalFileName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SourceResumeSummaryMeta {
  id: string;
  title: string;
  sourceType: SourceResumeSourceType;
  parseId?: string | null;
  originalFileName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RequirementJudgmentBundle {
  version: 'requirement-judgment-v2'
  judgmentRevision: string
  sourceRevision: string
  items: Array<{
    requirementId: string
    status: 'direct' | 'transferable_or_partial' | 'unproven' | 'not_met'
    supportRelation: 'domain_transfer' | 'partial_coverage' | 'both' | null
    supportedAspects: Array<{aspectId: string; text: string; evidenceIds: string[]}>
    unprovenAspects: Array<{aspectId: string; text: string; evidenceIds: string[]}>
    evidenceIds: string[]
    roleBoundary: string
    conflict: string | null
  }>
}

export interface ExperienceDuration {
  version: 'experience-duration-v2'
  policy: 'month_boundary_union_no_runtime_extension'
  sourceAsOf: string | null
  fullTime: {months: number | null; knownLowerBoundMonths: number; scopeIds: string[]; unresolvedScopeIds: string[]}
  internship: {months: number | null; knownLowerBoundMonths: number; scopeIds: string[]; unresolvedScopeIds: string[]}
  excludedScopeIds: string[]
  reasons: string[]
}
