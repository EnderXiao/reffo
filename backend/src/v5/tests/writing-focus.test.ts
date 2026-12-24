import { describe, expect, test } from 'bun:test'
import { buildWritingFocus, measureWritingFocusCoverage, selectWritingEvidence, selectWritingProjectScopes, sourcePracticeFacets, WRITING_FOCUS_VERSION } from '@/v5/planning/writing-focus'
import { createTargetingFixture } from './targeting-fixtures'
import { projectLegacyMatch, validateJobFitMap } from '@/v5/targeting/fit'
import { buildAdaptiveStrategy } from '@/v5/adaptive-policy'
import { buildDeterministicV5ResumePlan, validateGeneratedResumeArtifact, validateV5ResumePlan } from '@/v5/validators'
import { v5ResumePlanSchema } from '@/v5/schemas'
import { createV5ResultFixture } from './fixtures'
import { buildV5DeliveryDiagnostics, assessV5DeliveryGate, isV5DeliveryDiagnostics } from '@/v5/delivery-gate'
import { sanitizeV5DeliveryDiagnostics } from '@/v5/evaluation-runner-support'
import type { EvidenceAtom } from '@/v5/types'

describe('writing focus planning', () => {
  test('retains independently supported task practice while compound qualifications stay unknown', () => {
    const fixture = createTargetingFixture()
    fixture.fit.links = fixture.fit.links.filter(link => link.targetId.startsWith('job:'))
    const fit = validateJobFitMap(fixture.fit, fixture.targets, fixture.resume).value!
    const match = projectLegacyMatch(fit, fixture.targets, fixture.resume, fixture.job)
    const focus = buildWritingFocus({...fixture, fit})
    const strategy = buildAdaptiveStrategy({...fixture, match})
    const plan = buildDeterministicV5ResumePlan({...fixture, match, ...strategy, writingFocus: focus})
    expect(match.requirementMatches.every(item => item.status === 'currently_unproven')).toBe(true)
    expect(plan.primaryRequirementIds).toEqual([])
    expect(plan.primaryFocusIds!.length).toBeGreaterThan(0)
    expect(plan.evidencePillars.some(pillar => pillar.focusIds?.length)).toBe(true)
    expect(v5ResumePlanSchema.safeParse(plan).success).toBe(true)
    const checked = validateV5ResumePlan({...fixture, match, ...strategy, plan, gateMode: 'relaxed_release'})
    expect(checked.issues.filter(issue => /WRITING_FOCUS|PILLAR|DIRECT_MISSING|PRIMARY_REQUIREMENT/.test(issue.code))).toEqual([])
  })

  test('does not multiply one practice across task, condition and attribute labels', () => {
    const fixture = createTargetingFixture(), focus = buildWritingFocus(fixture)
    expect(focus).toHaveLength(3)
    expect(new Set(focus.map(item => item.coverageKey)).size).toBe(1)
    const plan = {writingFocusVersion: WRITING_FOCUS_VERSION, writingFocus: focus, primaryFocusIds: focus.map(item => item.focusId)}
    expect(measureWritingFocusCoverage(plan, [])).toEqual({numerator: 0, denominator: 1})
    expect(measureWritingFocusCoverage(plan, [fixture.business.evidenceId])).toEqual({numerator: 1, denominator: 1})
    expect(measureWritingFocusCoverage({}, [])).toBeNull()
  })

  test('preserves partial practice boundaries and excludes skills and unverified numerical results', () => {
    const fixture = createTargetingFixture()
    fixture.fit.links = fixture.fit.links.map(link => ({...link, status: 'weak_signal'}))
    const focus = buildWritingFocus(fixture)
    expect(focus.every(item => item.selectionBasis === 'partial_practice' && item.limitation.length > 0)).toBe(true)
    fixture.business.claimType = 'result'
    fixture.business.riskFlags.push('uncertain')
    expect(buildWritingFocus(fixture)).toEqual([])
    fixture.business.claimType = 'skill'
    fixture.business.riskFlags = []
    expect(buildWritingFocus(fixture)).toEqual([])
  })

  test('selects distinctive evidence before trimming projects, regardless of input order', () => {
    const fixture = createTargetingFixture()
    const atoms = ['a', 'b', 'c', 'special'].map((id, index) => ({...fixture.business,
      evidenceId: `ev_${id}`, sourceScopeId: `scope_${id}`, sourceSpan: {start: index * 100, end: index * 100 + 20}}))
    const base = buildWritingFocus(fixture)[0]
    const focuses = [
      {...base, evidenceIds: atoms.slice(0, 3).map(atom => atom.evidenceId), coverageKey: 'general'},
      {...base, focusId: 'special', targetId: 'job:attribute:special', targetKind: 'attribute' as const,
        evidenceIds: [atoms[3].evidenceId], coverageKey: 'special', selectionBasis: 'partial_practice' as const},
    ]
    const select = (items: typeof atoms) => selectWritingProjectScopes({scopes: new Map(items.map(atom => [atom.sourceScopeId, [atom]])),
      focus: focuses, retainedWorkEvidenceIds: [atoms[0].evidenceId], limit: 3,
      compareAtoms: (a, b) => a.sourceSpan.start - b.sourceSpan.start})
    const result = select(atoms)
    expect([...result.scopeIds][0]).toBe('scope_special')
    expect(result.scopeIds.size).toBe(3)
    expect(result.decisions.find(item => item.scopeId === 'scope_special')?.reason).toBe('incremental_coverage')
    expect([...select([...atoms].reverse()).scopeIds]).toEqual([...result.scopeIds])
  })

  test('prefers the source fact that directly names the target job focus', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const generic = {...f.business, evidenceId: 'generic', sourceScopeId: 'generic',
      verbatimText: '参与用户访谈并整理用户需求。'}
    const focused = {...f.business, evidenceId: 'focused', sourceScopeId: 'focused',
      verbatimText: '参与用户访谈并整理用户反馈分析。'}
    const focus = {...base, title: '定期收集和分析用户反馈，理解用户需求与行为',
      evidenceIds: [generic.evidenceId, focused.evidenceId], coverageKey: 'user-feedback'}
    const selected = selectWritingProjectScopes({scopes: new Map([[generic.sourceScopeId, [generic]], [focused.sourceScopeId, [focused]]]),
      focus: [focus], retainedWorkEvidenceIds: [], limit: 1, softTarget: 1,
      compareAtoms: () => 0})

    expect(sourcePracticeFacets(generic)).toEqual(sourcePracticeFacets(focused))
    expect([...selected.scopeIds]).toEqual(['focused'])
  })

  test('selects the JD-specific fact when two facts share one experience', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const productDiscovery = {...f.business, evidenceId: 'product-discovery', sourceScopeId: 'same-work',
      verbatimText: '开展用户访谈并整理需求优先级。', sourceSpan: {start: 100, end: 120}}
    const storeOperations = {...f.business, evidenceId: 'store-operations', sourceScopeId: 'same-work',
      verbatimText: '完善门店任务配置、目标下发和考核回执流程。', sourceSpan: {start: 200, end: 230}}
    const choose = (title: string, evidenceId: string) => {
      const focus = [{...base, title, evidenceIds: [evidenceId], coverageKey: evidenceId}]
      return selectWritingEvidence({atoms: [productDiscovery, storeOperations], focus, projectScopeIds: new Set(),
        limit: 1, projectLimit: 0, compareAtoms: (a, b) => a.sourceSpan.start - b.sourceSpan.start})[0]
    }
    expect(choose('用户研究和需求优先级分析', productDiscovery.evidenceId)).toBe(productDiscovery.evidenceId)
    expect(choose('门店任务与目标运营', storeOperations.evidenceId)).toBe(storeOperations.evidenceId)
  })

  test('scores facts individually when one JD focus links to several facts in the same experience', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const generic = {...f.business, evidenceId: 'generic-work', sourceScopeId: 'same-work',
      verbatimText: '参与产品需求梳理、版本迭代和团队协作。', sourceSpan: {start: 100, end: 125}}
    const targeted = {...f.business, evidenceId: 'targeted-work', sourceScopeId: 'same-work',
      verbatimText: '定期收集和分析用户反馈，跟踪用户需求与行为数据。', sourceSpan: {start: 200, end: 230}}
    const focus = {...base, title: '定期收集和分析用户反馈，深入了解用户需求和行为',
      evidenceIds: [generic.evidenceId, targeted.evidenceId], coverageKey: 'shared-job-focus'}
    const selected = selectWritingEvidence({atoms: [generic, targeted], focus: [focus], projectScopeIds: new Set(),
      limit: 1, projectLimit: 0, compareAtoms: (a, b) => a.sourceSpan.start - b.sourceSpan.start})

    expect(selected).toEqual([targeted.evidenceId])
  })

  test('independent source practices sharing a task can retain separate facets', () => {
    const fixture = createTargetingFixture()
    const second = {...fixture.business, evidenceId: 'ev_distinct_design', sourceScopeId: 'scope_distinct'}
    fixture.resume.evidenceAtoms.push(second)
    fixture.fit.links.find(link => link.targetId === 'job:attribute:a1')!.evidenceIds = [second.evidenceId]
    const focus = buildWritingFocus(fixture)
    expect(new Set(focus.map(item => item.coverageKey)).size).toBe(2)
  })

  test('a shared transferable target does not hide a distinctive source practice already compared with work', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const work = {...f.business, evidenceId: 'work', sourceScopeId: 'work', verbatimText: '完成用户访谈并梳理产品方案。'}
    const generic = {...f.business, evidenceId: 'generic', sourceScopeId: 'generic', verbatimText: '完成用户访谈并梳理产品方案。'}
    const distinct = {...f.business, evidenceId: 'distinct', sourceScopeId: 'distinct', verbatimText: '参与设计智能问答原型和人工复核流程。'}
    const focus = [{...base, evidenceIds: [work.evidenceId, generic.evidenceId, distinct.evidenceId], coverageKey: 'shared', priority: 'supporting' as const}]
    const selected = selectWritingProjectScopes({scopes: new Map([[generic.sourceScopeId, [generic]], [distinct.sourceScopeId, [distinct]]]),
      focus, retainedWorkEvidenceIds: [work.evidenceId], retainedWorkAtoms: [work], limit: 1,
      compareAtoms: (a, b) => a === generic ? -1 : 1})
    expect([...selected.scopeIds]).toEqual(['distinct'])
    expect(selected.decisions[0].reason).toBe('incremental_coverage')
    distinct.riskFlags = ['future_or_planned']
    expect(selectWritingProjectScopes({scopes: new Map([['generic', [generic]], ['distinct', [distinct]]]), focus,
      retainedWorkEvidenceIds: [work.evidenceId], retainedWorkAtoms: [work], limit: 1,
      compareAtoms: (a, b) => a === generic ? -1 : 1}).scopeIds.has('distinct')).toBe(false)
  })

  test('project target is soft only for incremental source facets within total budget', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const generic = {...f.business, evidenceId: 'generic', sourceScopeId: 'generic', verbatimText: '参与完成产品方案。'}
    const distinct = {...f.business, evidenceId: 'distinct', sourceScopeId: 'distinct', verbatimText: '完成用户访谈。'}
    const repeat = {...distinct, evidenceId: 'repeat', sourceScopeId: 'repeat'}
    const atoms = [generic, distinct, repeat]
    const selected = selectWritingProjectScopes({scopes: new Map(atoms.map(atom => [atom.sourceScopeId, [atom]])),
      focus: atoms.map((atom,index) => ({...base, focusId: atom.evidenceId, evidenceIds: [atom.evidenceId], coverageKey: atom.evidenceId,
        priority: index === 0 ? 'core' as const : 'supporting' as const})), retainedWorkEvidenceIds: [], limit: 3, softTarget: 1,
      compareAtoms: (a, b) => atoms.indexOf(a) - atoms.indexOf(b)})
    expect([...selected.scopeIds]).toEqual(['generic', 'distinct'])
    const match = projectLegacyMatch(f.fit, f.targets, f.resume, f.job)
    const legacy = buildAdaptiveStrategy({...f, match}), revised = buildAdaptiveStrategy({...f, match, projectSelectionPolicy: 'source_facets_v1'})
    expect(legacy.policy).not.toHaveProperty('projectSelectionPolicy')
    expect(revised.policy.projectSelectionTarget).toBe(legacy.policy.hardProjectMax)
    expect(revised.policy.hardTotalListItemMax).toBe(legacy.policy.hardTotalListItemMax)
    expect(revised.policy.outputLength).toEqual(legacy.policy.outputLength)
  })

  test('behavior analysis adds research interpretation beyond instrumentation and excludes planned-only practice', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const instrumentation = {...f.business, evidenceId: 'instrumentation', sourceScopeId: 'work', verbatimText: '完成埋点设计与数据看板。'}
    const research = {...f.business, evidenceId: 'research', sourceScopeId: 'research', verbatimText: '开展用户访谈、行为分析，形成使用研究和重优化方向材料。'}
    expect(sourcePracticeFacets(instrumentation)).not.toContain('behavior_analysis')
    expect(sourcePracticeFacets(research)).toContain('behavior_analysis')
    expect(sourcePracticeFacets({...research, riskFlags: ['future_or_planned']})).toEqual([])
    const selected = selectWritingProjectScopes({scopes: new Map([['research', [research]]]),
      focus: [{...base, evidenceIds: [instrumentation.evidenceId, research.evidenceId]}],
      retainedWorkEvidenceIds: [instrumentation.evidenceId], retainedWorkAtoms: [instrumentation], limit: 2, softTarget: 0,
      compareAtoms: () => 0})
    expect([...selected.scopeIds]).toEqual(['research'])
  })

  test('prioritizes distinct store operations practice alongside target management', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const taskSystem = {...f.business, evidenceId: 'task_system', sourceScopeId: 'task_system',
      verbatimText: '针对多渠道指令分散、任务回收困难及配置复杂的问题，完善任务配置、下发、执行、回执与考核流程，推动任务模板、多动作配置和执行力数据追踪。'}
    const taskResults = {...f.business, evidenceId: 'task_results', sourceScopeId: 'task_system', claimType: 'result' as const,
      verbatimText: '系统支持90+任务类型、触达4万+员工，门店OA替代率62.51%，考核任务按时完成率由63.02%提升至88%。'}
    const goalSystem = {...f.business, evidenceId: 'goal_system', sourceScopeId: 'goal_system',
      verbatimText: '扩展占比型目标、营销额挑战目标和多组织层级，适配共享员工，优化目标分配并增加店长、片区主任提醒；门店与员工目标下发及时率分别达到90.7%和68.4%。'}
    const generic = {...f.business, evidenceId: 'generic_project', sourceScopeId: 'generic_project',
      verbatimText: '参与产品方案讨论并协同完成项目。'}
    expect(sourcePracticeFacets(taskSystem)).toContain('task_operations')
    expect(sourcePracticeFacets(taskResults)).toContain('store_operations_metrics')
    expect(sourcePracticeFacets(goalSystem)).toContain('goal_management')
    expect(sourcePracticeFacets(goalSystem)).toContain('store_operations_metrics')
    const focus = [taskSystem, taskResults, goalSystem, generic].map(atom => ({...base, focusId: atom.evidenceId,
      targetId: `job:task:${atom.evidenceId}`, evidenceIds: [atom.evidenceId], coverageKey: atom.evidenceId}))
    const selected = selectWritingProjectScopes({scopes: new Map([
      ['task_system', [taskSystem, taskResults]], ['goal_system', [goalSystem]], ['generic_project', [generic]],
    ]), focus, retainedWorkEvidenceIds: [], limit: 2, softTarget: 2,
      compareAtoms: (a, b) => a.sourceSpan.start - b.sourceSpan.start})
    expect([...selected.scopeIds].sort()).toEqual(['goal_system', 'task_system'])
  })

  test('protects a project that uniquely supports an uncovered core JD focus', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const core = {...f.business, evidenceId: 'unique-core-project', sourceScopeId: 'unique-core-project',
      verbatimText: '设计AI即时辅导、数据复盘和审核评分能力。'}
    const broadA = {...f.business, evidenceId: 'broad-a', sourceScopeId: 'broad-a',
      verbatimText: '完善门店任务配置和执行回执流程。'}
    const broadB = {...f.business, evidenceId: 'broad-b', sourceScopeId: 'broad-b',
      verbatimText: '优化门店目标分配和激励规则。'}
    const focuses = [
      {...base, focusId: 'ai-core', targetId: 'job:task:ai', priority: 'core' as const,
        title: '门店AI即时辅导与策略推荐', evidenceIds: [core.evidenceId], coverageKey: 'ai-core'},
      {...base, focusId: 'broad', targetId: 'job:task:operations', priority: 'supporting' as const,
        title: '门店运营产品设计', evidenceIds: [broadA.evidenceId, broadB.evidenceId], coverageKey: 'broad'},
    ]
    const result = selectWritingProjectScopes({scopes: new Map([[core.sourceScopeId, [core]], [broadA.sourceScopeId, [broadA]],
      [broadB.sourceScopeId, [broadB]]]), focus: focuses, retainedWorkEvidenceIds: [], limit: 2,
      compareAtoms: (a, b) => a.sourceSpan.start - b.sourceSpan.start || a.evidenceId.localeCompare(b.evidenceId)})
    expect(result.scopeIds.has(core.sourceScopeId)).toBe(true)
    expect(result.decisions.find(item => item.scopeId === core.sourceScopeId)?.reason).toBe('core_focus_protection')
  })

  test('does not protect project evidence when the retained work already covers its core focus', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const work = {...f.business, evidenceId: 'work-core-evidence', sourceScopeId: 'work-core',
      verbatimText: '设计AI即时辅导和审核评分流程。'}
    const project = {...work, evidenceId: 'project-core-evidence', sourceScopeId: 'project-core'}
    const focus = {...base, focusId: 'core-ai', targetId: 'job:task:ai', priority: 'core' as const,
      title: 'AI即时辅导与审核评分', evidenceIds: [work.evidenceId, project.evidenceId], coverageKey: 'core-ai'}
    const result = selectWritingProjectScopes({scopes: new Map([[project.sourceScopeId, [project]]]), focus: [focus],
      retainedWorkEvidenceIds: [work.evidenceId], retainedWorkAtoms: [work], limit: 1,
      compareAtoms: (a, b) => a.evidenceId.localeCompare(b.evidenceId)})
    expect(result.decisions.find(item => item.scopeId === project.sourceScopeId)?.reason).toBe('concrete_practice')
  })

  test('protects multiple unique core project scopes when their combined needs exceed the default cap', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const scopes = new Map<string, EvidenceAtom[]>(), focus: ReturnType<typeof buildWritingFocus> = []
    for (let index = 0; index < 3; index += 1) {
      const scopeId = `unique-core-${index}`
      const atom = {...f.business, evidenceId: `${scopeId}-evidence`, sourceScopeId: scopeId,
        verbatimText: `设计AI即时辅导项目${index}能力并形成具体流程。`}
      scopes.set(scopeId, [atom])
      focus.push({...base, focusId: `focus-${index}`, targetId: `job:task:core-${index}`, priority: 'core',
        title: `AI即时辅导${index}`, evidenceIds: [atom.evidenceId], coverageKey: `core-${index}`})
    }
    const result = selectWritingProjectScopes({scopes, focus, retainedWorkEvidenceIds: [], limit: 3,
      compareAtoms: (a, b) => a.evidenceId.localeCompare(b.evidenceId)})
    expect(result.scopeIds).toEqual(new Set(scopes.keys()))
    expect(result.decisions.filter(item => item.reason === 'core_focus_protection')).toHaveLength(3)
  })

  test('expands project and business budgets by one when a rich resume has a unique core project', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const focus = [] as ReturnType<typeof buildWritingFocus>
    for (let projectIndex = 0; projectIndex < 4; projectIndex += 1) {
      const scopeId = `core-project-${projectIndex}`
      f.resume.timeline.push({scopeId, kind: 'project', organization: '甲公司', title: `项目${projectIndex}`,
        start: '2025', end: null, evidenceIds: []})
      for (let factIndex = 0; factIndex < 4; factIndex += 1) {
        const evidenceId = `${scopeId}-fact-${factIndex}`
        f.resume.evidenceAtoms.push({...f.business, evidenceId, sourceScopeId: scopeId, claimType: 'action',
          verbatimText: `设计AI即时辅导项目${projectIndex}能力${factIndex}并明确使用边界。`,
          normalizedClaim: `设计AI即时辅导项目${projectIndex}能力${factIndex}并明确使用边界。`,
          riskFlags: [], status: 'source_supported', sourceSpan: {start: 500 + projectIndex * 40 + factIndex * 5,
            end: 520 + projectIndex * 40 + factIndex * 5}})
        f.resume.timeline.at(-1)!.evidenceIds.push(evidenceId)
      }
      focus.push({...base, focusId: `focus-${scopeId}`, targetId: `job:task:${scopeId}`, priority: 'core',
        evidenceIds: [f.resume.timeline.at(-1)!.evidenceIds[0]!], coverageKey: `focus-${scopeId}`})
    }
    const match = projectLegacyMatch(f.fit, f.targets, f.resume, f.job)
    const strategy = buildAdaptiveStrategy({...f, match, writingFocus: focus})
    expect(strategy.profile.evidenceRichness).toBe('rich')
    expect(strategy.policy.hardProjectMax).toBe(4)
    expect(strategy.policy.targetBusinessBulletTarget).toBe(13)
    expect(strategy.policy.hardTotalListItemMax).toBe(19)
  })

  test('reserves enough project slots for multiple unique core focuses up to the project cap', () => {
    const f = createTargetingFixture(), base = buildWritingFocus(f)[0]
    const focus = [] as ReturnType<typeof buildWritingFocus>
    for (let projectIndex = 0; projectIndex < 4; projectIndex += 1) {
      const scopeId = `sparse-core-project-${projectIndex}`
      const evidenceId = `${scopeId}-fact`
      f.resume.timeline.push({scopeId, kind: 'project', organization: '甲公司', title: `项目${projectIndex}`,
        start: '2025', end: null, evidenceIds: [evidenceId]})
      f.resume.evidenceAtoms.push({...f.business, evidenceId, sourceScopeId: scopeId, claimType: 'action',
        verbatimText: `设计AI即时辅导项目${projectIndex}能力并明确使用边界。`,
        normalizedClaim: `设计AI即时辅导项目${projectIndex}能力并明确使用边界。`,
        riskFlags: [], status: 'source_supported', sourceSpan: {start: 600 + projectIndex * 30, end: 625 + projectIndex * 30}})
      focus.push({...base, focusId: `focus-${scopeId}`, targetId: `job:task:${scopeId}`, priority: 'core',
        evidenceIds: [evidenceId], coverageKey: `focus-${scopeId}`})
    }
    const match = projectLegacyMatch(f.fit, f.targets, f.resume, f.job)
    const strategy = buildAdaptiveStrategy({...f, match, writingFocus: focus})
    expect(strategy.profile.evidenceRichness).toBe('sparse')
    expect(strategy.policy.hardProjectMax).toBe(4)
  })

  test('same source resume selects different project facts for different job focuses', () => {
    const f = createTargetingFixture()
    const base = f.business
    const ai = {...base, evidenceId: 'ev_ai_product', sourceScopeId: 'scope_ai_product',
      verbatimText: '设计智能问答原型并明确人工复核流程。', normalizedClaim: '设计智能问答原型并明确人工复核流程。',
      sourceSpan: {start: 500, end: 520}}
    const retail = {...base, evidenceId: 'ev_retail_ops', sourceScopeId: 'scope_retail_ops',
      verbatimText: '设计门店任务配置、员工目标下发和考核回执流程，提升门店任务按时完成率。',
      normalizedClaim: '设计门店任务配置、员工目标下发和考核回执流程，提升门店任务按时完成率。',
      sourceSpan: {start: 600, end: 640}}
    const general = {...base, evidenceId: 'ev_general_project', sourceScopeId: 'scope_general_project',
      verbatimText: '参与常规业务功能迭代并整理版本需求。', normalizedClaim: '参与常规业务功能迭代并整理版本需求。',
      sourceSpan: {start: 700, end: 730}}
    f.resume.evidenceAtoms.push(ai, retail, general)
    f.resume.timeline.push(
      {scopeId: ai.sourceScopeId, kind: 'project', organization: '甲公司', title: '智能问答项目', start: '2024', end: '2025', evidenceIds: [ai.evidenceId]},
      {scopeId: retail.sourceScopeId, kind: 'project', organization: '甲公司', title: '门店任务项目', start: '2023', end: '2024', evidenceIds: [retail.evidenceId]},
      {scopeId: general.sourceScopeId, kind: 'project', organization: '甲公司', title: '常规功能迭代', start: '2022', end: '2023', evidenceIds: [general.evidenceId]},
    )
    const match = projectLegacyMatch(f.fit, f.targets, f.resume, f.job)
    const strategy = buildAdaptiveStrategy({...f, match, projectSelectionPolicy: 'source_facets_v1'})
    strategy.policy.hardProjectMax = 2
    strategy.policy.hardTotalListItemMax = 10
    strategy.policy.targetBusinessBulletMin = 2
    strategy.policy.targetBusinessBulletTarget = 3
    strategy.policy.targetBusinessBulletMax = 4
    const makeFocus = (targetId: string, title: string, evidenceId: string) => [{
      focusId: `focus_${targetId}`, targetId, targetKind: 'task' as const, title,
      priority: 'core' as const, selectionBasis: 'supported' as const, evidenceIds: [evidenceId],
      requirementIds: [], taskIds: [], coverageKey: `coverage_${evidenceId}`, limitation: '只表达已证实的同段实践。',
    }]
    const aiFocus = makeFocus('job:ai', '设计 AI 产品与智能问答应用', ai.evidenceId)
    const retailFocus = makeFocus('job:retail', '规划门店运营任务和目标管理流程', retail.evidenceId)
    const build = (focus: typeof aiFocus) => buildDeterministicV5ResumePlan({...f, match, ...strategy,
      writingFocus: focus, preserveWorkCoverage: true})
    const aiPlan = build(aiFocus), retailPlan = build(retailFocus)
    const aiSelected = new Set(aiPlan.scopePlans.flatMap(scope => scope.selectedEvidenceIds))
    const retailSelected = new Set(retailPlan.scopePlans.flatMap(scope => scope.selectedEvidenceIds))

    expect(aiSelected.has(ai.evidenceId)).toBe(true)
    expect(aiSelected.has(retail.evidenceId)).toBe(false)
    expect(retailSelected.has(retail.evidenceId)).toBe(true)
    expect(retailSelected.has(ai.evidenceId)).toBe(false)
    expect(aiSelected.has(general.evidenceId)).toBe(false)
    expect(retailSelected.has(general.evidenceId)).toBe(false)
    expect(aiPlan.scopePlans.find(scope => scope.scopeId === ai.sourceScopeId)?.treatment).toBe('include')
    expect(retailPlan.scopePlans.find(scope => scope.scopeId === retail.sourceScopeId)?.treatment).toBe('include')
    expect(aiPlan.scopePlans.find(scope => scope.scopeId === retail.sourceScopeId)?.treatment).toBe('omit')
    expect(retailPlan.scopePlans.find(scope => scope.scopeId === ai.sourceScopeId)?.treatment).toBe('omit')
  })

  test('validates focus references instead of allowing unproven requirements to certify a pillar', () => {
    const fixture = createTargetingFixture(), match = projectLegacyMatch(fixture.fit, fixture.targets, fixture.resume, fixture.job)
    const strategy = buildAdaptiveStrategy({...fixture, match})
    const plan = buildDeterministicV5ResumePlan({...fixture, match, ...strategy, writingFocus: buildWritingFocus(fixture)})
    plan.evidencePillars.find(pillar => pillar.focusIds?.length)!.focusIds = ['missing']
    expect(validateV5ResumePlan({...fixture, match, ...strategy, plan}).issues.some(issue => issue.code === 'PILLAR_FOCUS_NOT_SUPPORTED')).toBe(true)
  })

  test('rejects a focus carrying an unverified result even if a supplied plan selected it', () => {
    const fixture = createTargetingFixture(), match = projectLegacyMatch(fixture.fit, fixture.targets, fixture.resume, fixture.job)
    const strategy = buildAdaptiveStrategy({...fixture, match})
    const plan = buildDeterministicV5ResumePlan({...fixture, match, ...strategy, writingFocus: buildWritingFocus(fixture)})
    fixture.business.claimType = 'result'
    fixture.business.riskFlags.push('uncertain')
    expect(validateV5ResumePlan({...fixture, match, ...strategy, plan}).issues.some(issue => issue.code === 'WRITING_FOCUS_INVALID')).toBe(true)
  })

  test('reports actual artifact focus coverage loss even while the qualification proof survives', () => {
    const result = createV5ResultFixture(), fixture = createTargetingFixture()
    const focuses = buildWritingFocus(fixture)
    const businessId = fixture.business.evidenceId
    Object.assign(result.resumePlan, {writingFocusVersion: WRITING_FOCUS_VERSION, writingFocus: focuses,
      primaryFocusIds: focuses.map(focus => focus.focusId), scopeSelectionDecisions: [],
      stableCoreEvidenceIds: [], primaryRequirementIds: [fixture.job.requirementAtoms[1].requirementId]})
    result.resumePlan.evidencePillars.push({pillarId: 'focus', title: '产品实践', requirementIds: [],
      focusIds: focuses.map(focus => focus.focusId), evidenceIds: [businessId], role: 'jd_primary'})
    const businessClaims = result.artifact.claims.filter(claim => claim.evidenceIds.includes(businessId))
    for (const claim of businessClaims) result.artifact.markdown = result.artifact.markdown.replace(claim.outputText, '')
    result.artifact.claims = result.artifact.claims.filter(claim => !businessClaims.includes(claim))
    const validation = validateGeneratedResumeArtifact({artifact: result.artifact, resume: result.resumeEvidenceBundle,
      plan: result.resumePlan, policy: {...result.generationPolicy, targetBusinessBulletTarget: 0, stableCoreCoverageMin: 0}})
    expect(validation.issues).toContainEqual(expect.objectContaining({code: 'PLAN_COVERAGE_REGRESSION',
      evidenceIds: expect.arrayContaining([businessId])}))
    expect(measureWritingFocusCoverage(result.resumePlan, result.artifact.claims.flatMap(claim => claim.evidenceIds)))
      .toEqual({numerator: 0, denominator: 1})
  })

  test('v3 diagnostics preserve focus coverage independently from qualification coverage', () => {
    const result = createV5ResultFixture(), fixture = createTargetingFixture()
    const focus = buildWritingFocus(fixture)
    Object.assign(result.resumePlan, {writingFocusVersion: WRITING_FOCUS_VERSION, writingFocus: focus,
      primaryFocusIds: focus.map(item => item.focusId), scopeSelectionDecisions: []})
    const diagnostics = buildV5DeliveryDiagnostics({assessment: assessV5DeliveryGate({validationPassed: true, usedSafeFallback: false, hasAdvisoryQualityIssues: false}),
      resume: result.resumeEvidenceBundle, match: result.matchAnalysis, plan: result.resumePlan, policy: result.generationPolicy,
      artifact: result.artifact, state: 'succeeded', planOrigin: 'deterministic_quality', artifactOrigin: 'server_compiler',
      usedSafeFallback: false, usedAnyFallback: false, interview: 'deferred', finalValidationIssues: [], rejectedCandidateIssues: []})
    expect(diagnostics.version).toBe('v5-delivery-diagnostics-v3')
    expect(diagnostics.metrics?.primaryWritingFocusCoverage).toEqual({numerator: 1, denominator: 1})
    expect(isV5DeliveryDiagnostics(diagnostics)).toBe(true)
    expect(sanitizeV5DeliveryDiagnostics(diagnostics)).toEqual(diagnostics)
    const missing = structuredClone(diagnostics)
    delete missing.metrics!.primaryWritingFocusCoverage
    expect(isV5DeliveryDiagnostics(missing)).toBe(false)
    expect(() => sanitizeV5DeliveryDiagnostics(missing)).toThrow()
  })
})
