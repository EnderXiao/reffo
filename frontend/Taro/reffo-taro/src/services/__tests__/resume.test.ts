import {ResumeApi} from '../resume';
import {apiClient} from '../api';
import {RequestError} from '@/utils/request';
import {resumeTextFingerprint} from '@/shared/resume-strategy';
import {createCompletionDocument, createPlainCompletionDocument} from '@/shared/resume-completion';
import type {ResumeAnalysis, MatchingResult, StructuredResume} from '@/types';

// Mock apiClient
const mockPost = jest.fn();
apiClient.post = mockPost as any;

describe('ResumeApi', () => {
  let resumeApi: ResumeApi;

  beforeEach(() => {
    resumeApi = new ResumeApi();
    mockPost.mockClear();
  });

  describe('analyzeResume', () => {
    const sampleResume = `# 张三

## 个人信息
- 邮箱: zhangsan@example.com
- 电话: 138****1234

## 工作经历
### 软件工程师 | ABC 公司 | 2020-2023
- 负责后端开发
- 参与系统设计`;

    const mockAnalysisResponse: ResumeAnalysis = {
      quality_score: 75,
      strengths: ['工作经历清晰', '技术栈明确'],
      weaknesses: ['缺少项目经验', '技能描述不够详细'],
      suggestions: ['添加具体项目案例', '量化工作成果'],
      capability_summary: '3 年后端开发经验，熟悉系统设计',
      structured_resume: {
        personal_info: {
          name: '张三',
          email: 'zhangsan@example.com',
          phone: '138****1234',
        },
        education: [],
        experience: [
          {
            company: 'ABC 公司',
            position: '软件工程师',
            start_date: '2020',
            end_date: '2023',
            responsibilities: ['负责后端开发', '参与系统设计'],
            achievements: [],
          },
        ],
        projects: [],
        skills: {
          hard_skills: [],
          soft_skills: [],
        },
      } as StructuredResume,
    };

    test('should analyze resume successfully', async () => {
      // Mock API 响应
      mockPost.mockResolvedValue({
        analysis: mockAnalysisResponse,
      });

      // 调用方法
      const result = await resumeApi.analyzeResume(sampleResume);

      // 验证 API 调用
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(mockPost).toHaveBeenCalledWith('/mvp/analyze', {
        resume_markdown: sampleResume,
      }, {timeout: 120000});

      // 验证返回结果
      expect(result).toEqual(mockAnalysisResponse);
      expect(result.quality_score).toBe(75);
      expect(result.strengths).toHaveLength(2);
      expect(result.weaknesses).toHaveLength(2);
      expect(result.suggestions).toHaveLength(2);
    });

    test('分析和匹配同步入口携带两份 OCR 来源标识', async () => {
      const trace = {resumeParseId: '33333333-3333-4333-8333-333333333333', jdParseId: '44444444-4444-4444-8444-444444444444'};
      mockPost.mockResolvedValueOnce({analysis: mockAnalysisResponse});
      const analysis = await resumeApi.analyzeResume(sampleResume, {landing: true, ...trace});
      expect(mockPost).toHaveBeenLastCalledWith('/mvp/analyze', expect.objectContaining({
        landing: true, resume_parse_id: trace.resumeParseId, jd_parse_id: trace.jdParseId,
      }), expect.any(Object));
      mockPost.mockResolvedValueOnce({match_score: null});
      await resumeApi.matchResume(analysis, '负责用户研究与产品策略规划', {landing: true, ...trace});
      expect(mockPost).toHaveBeenLastCalledWith('/mvp/match', expect.objectContaining({
        landing: true, resume_parse_id: trace.resumeParseId, jd_parse_id: trace.jdParseId,
      }), expect.any(Object));
    });

    test('should throw error when resume is empty', async () => {
      await expect(resumeApi.analyzeResume('')).rejects.toThrow(
        '简历内容不能为空且至少需要 10 个字符',
      );

      // 不应该调用 API
      expect(mockPost).not.toHaveBeenCalled();
    });

    test('should throw error when resume is too short', async () => {
      await expect(resumeApi.analyzeResume('短')).rejects.toThrow(
        '简历内容不能为空且至少需要 10 个字符',
      );

      // 不应该调用 API
      expect(mockPost).not.toHaveBeenCalled();
    });

    test('should throw error when resume is only whitespace', async () => {
      await expect(resumeApi.analyzeResume('   \n\n   ')).rejects.toThrow(
        '简历内容不能为空且至少需要 10 个字符',
      );

      // 不应该调用 API
      expect(mockPost).not.toHaveBeenCalled();
    });

    test('should handle API error', async () => {
      // Mock API 错误
      const apiError = new RequestError('分析失败', 'ANALYSIS_FAILED', 500);
      mockPost.mockRejectedValue(apiError);

      // 调用方法并验证错误
      await expect(resumeApi.analyzeResume(sampleResume)).rejects.toThrow(
        apiError,
      );

      // 验证 API 被调用
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    test('should handle network error', async () => {
      // Mock 网络错误
      const networkError = new RequestError('网络连接失败', 'NETWORK_ERROR');
      mockPost.mockRejectedValue(networkError);

      // 调用方法并验证错误
      await expect(resumeApi.analyzeResume(sampleResume)).rejects.toThrow(
        networkError,
      );
    });

    test('should accept minimum valid resume length', async () => {
      // Mock API 响应
      mockPost.mockResolvedValue({
        analysis: mockAnalysisResponse,
      });

      // 10 个字符的简历（最小有效长度）
      const minResume = '1234567890';
      await resumeApi.analyzeResume(minResume);

      // 验证 API 被调用
      expect(mockPost).toHaveBeenCalledWith('/mvp/analyze', {
        resume_markdown: minResume,
      }, {timeout: 120000});
    });
  });

  describe('step endpoint contracts', () => {
    const structuredResume: StructuredResume = {
      personal_info: {name: '张三'},
      education: [],
      experience: [{
        company: '示例公司',
        position: '产品经理',
        time_range: '2023-至今',
        responsibilities: ['负责用户调研'],
        achievements: ['推动产品上线'],
      }],
      projects: [],
      skills: {hard_skills: ['用户调研'], soft_skills: []},
    };
    const analysis: ResumeAnalysis = {
      quality_score: 75,
      strengths: [],
      weaknesses: [],
      suggestions: [],
      capability_summary: '具备产品经验',
      structured_resume: structuredResume,
    };
    const jdStructure = {
      basic_info: {title: '产品经理', company: '目标公司', location: '长沙'},
      hard_requirements: {required_skills: ['用户调研']},
      responsibilities: ['负责需求分析'],
      tasks: ['访谈客户'],
      soft_skills: ['跨团队协作'],
      nice_to_have: [],
      company_context: {
        explicit_signals: ['服务海外客户'],
        inferred_talent_preferences: ['重视客户洞察'],
        inference_basis: ['JD 明示服务海外客户'],
        confidence: 'medium' as const,
      },
    };
    const checkpointJdStructure = {...jdStructure, _v5_context: 'matching-token'};

    test('Landing 岗位预览发送简历正文，限定超时与单次请求', async () => {
      const response = {
        recommendation_id: 'recommendation-1',
        expires_at: '2026-12-02T00:30:00.000Z',
        jobs: [],
      };
      mockPost.mockResolvedValue(response);

      await expect(resumeApi.recommendLandingJobs('# 示例简历', {
        resumeParseId: '33333333-3333-4333-8333-333333333333',
      })).resolves.toEqual(response);
      expect(mockPost).toHaveBeenCalledWith('/mvp/landing/recommendations', {
        resume_markdown: '# 示例简历',
        resume_parse_id: '33333333-3333-4333-8333-333333333333',
      }, {timeout: 32000, retry: false});
    });

    test('没有源简历正文时拒绝请求岗位推荐', async () => {
      await expect(resumeApi.recommendLandingJobs(' ')).rejects.toThrow('简历正文为空');
      expect(mockPost).not.toHaveBeenCalled();
    });

    test('匹配 Landing 动态岗位时发送岗位选项令牌', async () => {
      mockPost.mockResolvedValue({match_score: 80});

      await resumeApi.matchResume(analysis, {recommendationOptionToken: 'a'.repeat(64)}, {landing: true});

      expect(mockPost).toHaveBeenCalledWith('/mvp/match', expect.objectContaining({
        recommendation_option_token: 'a'.repeat(64),
        landing: true,
      }), expect.any(Object));
    });

    test('面试建议请求发送 Landing 动态岗位令牌', async () => {
      mockPost.mockResolvedValue({questions: [], story_recommendations: [], follow_up_questions: []});

      await resumeApi.generateInterviewSuggestions(analysis, {
        match_score: 80,
        hard_requirements_match: [],
        skill_match: {matched_skills: [], missing_skills: [], match_percentage: 80},
        experience_match: {years_required: 0, years_actual: 0, relevant_experience: [], match_percentage: 80},
        optimization_suggestions: [],
      }, {
        optimized_resume: '# 张三\n具备用户研究和跨团队协作经历。',
        changes_summary: [],
        improvement_score: 5,
      }, {landing: true, recommendationOptionToken: 'a'.repeat(64)});

      expect(mockPost).toHaveBeenCalledWith('/mvp/interview', expect.objectContaining({
        landing: true,
        recommendation_option_token: 'a'.repeat(64),
      }), {timeout: 60000});
    });

    test.each([false, true])('生成结果保留服务端独立填写凭证，landing=%s', async landing => {
      const matching: MatchingResult = {
        match_score: 80, hard_requirements_match: [],
        skill_match: {matched_skills: [], missing_skills: [], match_percentage: 80},
        experience_match: {years_required: 0, years_actual: 0, relevant_experience: [], match_percentage: 80},
        optimization_suggestions: [], jd_structure: checkpointJdStructure,
      };
      const markdown = '# 张三\n主导门店流程优化。';
      const completionDocument = createCompletionDocument({schemaVersion: 'resume-completion-v2',
        documentId: 'generated-completion', blocks: createPlainCompletionDocument(markdown).blocks});
      const completionContext = 'a'.repeat(64);
      mockPost.mockResolvedValueOnce({optimized_resume: markdown, completion_document: completionDocument,
        completion_context: completionContext, changes_summary: [], improvement_score: 5});

      const generated = await resumeApi.generateOptimizedResume(analysis, matching,
        {...(landing ? {landing: true, presetJdId: 'preset-product'} : {}),
          resumeParseId: '33333333-3333-4333-8333-333333333333', jdParseId: '44444444-4444-4444-8444-444444444444'});

      expect(generated.completion_document).toEqual(completionDocument);
      expect(generated.completion_context).toBe(completionContext);
      expect(generated.completion_context).not.toBe(checkpointJdStructure._v5_context);
      expect(matching.jd_structure).toMatchObject({_v5_context: 'matching-token'});
      expect(mockPost).toHaveBeenCalledWith('/mvp/generate', expect.objectContaining({
        matching: expect.objectContaining({jd_structure: checkpointJdStructure}),
        resume_parse_id: '33333333-3333-4333-8333-333333333333', jd_parse_id: '44444444-4444-4444-8444-444444444444',
        ...(landing ? {landing: true, preset_jd_id: 'preset-product'} : {}),
      }), {timeout: 90000, header: {'X-Reffo-Completion-Schema': 'resume-completion-v4'}});
    });

    test('保留每个故事的完整讲述方案，不截掉第 4、5 条建议', async () => {
      const stories = [{
        title: '用户调研', background: '用户反馈审批链路复杂', result: '完成流程方案',
        storytelling_approach: ['从审批痛点切入', '说明访谈对象的选择', '解释优先级取舍', '展示流程方案', '准备异常场景追问'],
      }, {
        title: '交付协作', background: '多个团队共同交付', result: '按计划完成联调',
        storytelling_approach: ['先说明接口依赖', '交代本人负责的范围', '解释冲突处理', '展示联调验收结果'],
      }];
      mockPost.mockResolvedValue({questions: [], story_recommendations: stories, follow_up_questions: []});
      const matching: MatchingResult = {
        match_score: 80,
        hard_requirements_match: [],
        skill_match: {matched_skills: [], missing_skills: [], match_percentage: 80},
        experience_match: {years_required: 0, years_actual: 0, relevant_experience: [], match_percentage: 80},
        optimization_suggestions: [],
      };

      const result = await resumeApi.generateInterviewSuggestions(analysis, matching, {
        optimized_resume: '# 张三\n负责用户调研和跨团队产品交付', changes_summary: [], improvement_score: 5,
      });

      expect(result.story_recommendations).toEqual(stories);
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(mockPost).toHaveBeenCalledWith('/mvp/interview', expect.objectContaining({
        optimized_resume: '# 张三\n负责用户调研和跨团队产品交付',
      }), {timeout: 60000});
    });

    test('有服务端检查点时回取原生成快照用于面试，并保留人工填词正文', async () => {
      const checkpointAnalysis = {...analysis, structured_resume: {...structuredResume, _v5_context: 'resume-token'}};
      const matching: MatchingResult = {
        match_score: 80, hard_requirements_match: [],
        skill_match: {matched_skills: [], missing_skills: [], match_percentage: 80},
        experience_match: {years_required: 0, years_actual: 0, relevant_experience: [], match_percentage: 80},
        optimization_suggestions: [], jd_structure: checkpointJdStructure,
      };
      const original = '# 张三\n负责用户研究，并具体完成【待完善：本人设计；仅选实际做过的项】。';
      const edited = {optimized_resume: '# 张三\n负责用户研究，并具体完成原型设计。', changes_summary: [], improvement_score: 0};
      const preparation = {questions: ['请说明研究过程。'], story_recommendations: [], follow_up_questions: []};
      mockPost.mockResolvedValueOnce({optimized_resume: original}).mockResolvedValueOnce(preparation);

      const result = await resumeApi.generateInterviewSuggestions(checkpointAnalysis, matching, edited,
        {landing: true, presetJdId: 'preset-product'});

      expect(mockPost).toHaveBeenNthCalledWith(1, '/mvp/generate', expect.objectContaining({
        structured_resume: checkpointAnalysis.structured_resume,
        matching: expect.objectContaining({jd_structure: matching.jd_structure}),
        landing: true, preset_jd_id: 'preset-product',
      }), {timeout: 90000, header: {'X-Reffo-Completion-Schema': 'resume-completion-v4'}});
      expect(mockPost).toHaveBeenNthCalledWith(2, '/mvp/interview', {
        analysis: checkpointAnalysis, matching, optimized_resume: original,
        landing: true, preset_jd_id: 'preset-product',
      }, {timeout: 60000});
      expect(result).toEqual(preparation);
      expect(edited.optimized_resume).toBe('# 张三\n负责用户研究，并具体完成原型设计。');
      expect(checkpointAnalysis.structured_resume._v5_context).toBe('resume-token');
    });

    test('原生成快照取回失败时不退回人工编辑稿请求面试', async () => {
      const checkpointAnalysis = {...analysis, structured_resume: {...structuredResume, _v5_context: 'resume-token'}};
      const matching: MatchingResult = {
        match_score: 80, hard_requirements_match: [],
        skill_match: {matched_skills: [], missing_skills: [], match_percentage: 80},
        experience_match: {years_required: 0, years_actual: 0, relevant_experience: [], match_percentage: 80},
        optimization_suggestions: [], jd_structure: checkpointJdStructure,
      };
      const edited = {optimized_resume: '# 张三\n负责用户研究，并具体完成原型设计。', changes_summary: [], improvement_score: 0};
      mockPost.mockRejectedValueOnce(new Error('检查点已过期'));

      await expect(resumeApi.generateInterviewSuggestions(checkpointAnalysis, matching, edited))
        .rejects.toThrow('检查点已过期');
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(mockPost.mock.calls[0][0]).toBe('/mvp/generate');
      expect(edited.optimized_resume).toContain('具体完成原型设计');
    });

    test('空生成快照不能用编辑正文替代', async () => {
      const checkpointAnalysis = {...analysis, structured_resume: {...structuredResume, _v5_context: 'resume-token'}};
      const matching: MatchingResult = {
        match_score: 80, hard_requirements_match: [],
        skill_match: {matched_skills: [], missing_skills: [], match_percentage: 80},
        experience_match: {years_required: 0, years_actual: 0, relevant_experience: [], match_percentage: 80},
        optimization_suggestions: [], jd_structure: checkpointJdStructure,
      };
      mockPost.mockResolvedValueOnce({optimized_resume: ''});

      await expect(resumeApi.generateInterviewSuggestions(checkpointAnalysis, matching, {
        optimized_resume: '# 张三\n负责用户研究，并具体完成原型设计。', changes_summary: [], improvement_score: 0,
      })).rejects.toThrow('原生成简历结果不存在');
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    test('normalizes final-v3 matching fields for the result pages', async () => {
      mockPost.mockResolvedValue({
        match_score: 82,
        hard_requirements_match: {'用户调研': true},
        skill_match: {matched: ['用户调研'], missing: []},
        experience_match: '具备用户调研经验',
        soft_skills_match: '协作能力需要面试确认',
        strengths: ['用户调研经验'],
        weaknesses: ['跨团队协作证据不足'],
        weakness_details: [{
          id: 'G1',
          priority: 'high',
          is_required: false,
          weakness: '跨团队协作证据不足',
          evidence_type: 'wording_gap',
          jd_requirement: '跨团队协作推进需求落地',
          evidence: '源简历未显式描述协作对象',
          impact: '岗位关键协作能力不够醒目',
          suggestion: '仅在有真实证据时补充协作对象',
        }],
        positioning_strategy: '突出用户调研到产品落地的链路',
        optimization_suggestions: ['旧版摘要应被结构化策略覆盖'],
        optimization_strategy_details: [{
          id: 'S1',
          related_gap_ids: ['G1'],
          strategy_point: '前置用户调研证据',
          rationale: '直接回应岗位的调研优先级',
          optimization_example: {
            source_path: 'experience[0].responsibilities[0]',
            source_quote: '负责用户调研',
            optimized_content: '围绕用户调研推进需求落地',
          },
        }],
        context_fit: {
          company_alignment: '客户洞察方向相关',
          location_alignment: '待面试确认',
          hypotheses_used: ['重视客户洞察'],
        },
        jd_structure: jdStructure,
      });

      const result = await resumeApi.matchResume(
        analysis,
        '目标岗位负责用户调研、需求分析和产品方案落地',
      );

      expect(result.positioning_strategy).toBe('突出用户调研到产品落地的链路');
      expect(result.optimization_suggestions).toEqual(['前置用户调研证据']);
      expect(result.weakness_details?.[0]).toMatchObject({
        id: 'G1',
        priority: 'high',
        is_required: false,
        jd_requirement: '跨团队协作推进需求落地',
        impact: '岗位关键协作能力不够醒目',
      });
      expect(result.optimization_strategy_details?.[0]).toMatchObject({
        id: 'S1',
        related_gap_ids: ['G1'],
        strategy_point: '前置用户调研证据',
        optimization_example: {
          source_quote: '负责用户调研',
          optimized_content: '围绕用户调研推进需求落地',
        },
      });
      expect(result.context_fit?.hypotheses_used).toEqual(['重视客户洞察']);
      expect(result.jd_structure?.company_context?.confidence).toBe('medium');
    });

    test('converts normalized matching data back to the backend contract', async () => {
      const matching: MatchingResult = {
        match_score: 82,
        hard_requirements_match: [{requirement: '用户调研', matched: true}],
        skill_match: {
          matched_skills: ['用户调研'],
          missing_skills: [],
          match_percentage: 82,
        },
        experience_match: {
          years_required: 0,
          years_actual: 0,
          relevant_experience: ['具备用户调研经验'],
          match_percentage: 82,
        },
        optimization_suggestions: ['前置用户调研证据'],
        optimization_strategy_details: [{
          id: 'S1',
          related_gap_ids: ['G1'],
          strategy_point: '前置用户调研证据',
          rationale: '回应岗位调研优先级',
          optimization_example: {
            source_path: 'experience[0].responsibilities[0]',
            source_quote: '负责用户调研',
            optimized_content: '围绕用户调研推进需求落地',
          },
        }],
        positioning_strategy: '突出用户调研到产品落地的链路',
        jd_structure: jdStructure,
      };
      const markdown = '# 张三\n\n## 工作经历\n负责用户调研，形成需求清单';
      const review = {
        version: 'resume-strategy-v1', resumeFingerprint: resumeTextFingerprint(markdown),
        items: [{strategyId: 'S1', strategy: '前置用户调研证据', status: 'linked',
          explanation: '相关材料对应到以下正文。', references: [{outputPath: 'experience.1',
            location: '工作经历', quote: '负责用户调研，形成需求清单'}]}],
      };
      mockPost.mockResolvedValue({
        optimized_resume: markdown,
        completion_document: createPlainCompletionDocument(markdown),
        changes_summary: [],
        strategy_review: review,
        improvement_score: 7,
      });

      const generated = await resumeApi.generateOptimizedResume(analysis, matching, {
        landing: true,
        recommendationOptionToken: 'a'.repeat(64),
      });
      expect(generated.strategy_review).toEqual(review);
      expect(generated.completion_document).toEqual(createPlainCompletionDocument(markdown));
      expect(generated).not.toHaveProperty('completion_context');
      expect(generated.changes_summary).toEqual([]);

      expect(mockPost).toHaveBeenCalledWith(
        '/mvp/generate',
        {
          structured_resume: structuredResume,
          matching: expect.objectContaining({
            hard_requirements_match: {'用户调研': true},
            skill_match: {matched: ['用户调研'], missing: []},
            experience_match: '具备用户调研经验',
            positioning_strategy: '突出用户调研到产品落地的链路',
            optimization_strategy_details: matching.optimization_strategy_details,
            jd_structure: jdStructure,
          }),
          landing: true,
          recommendation_option_token: 'a'.repeat(64),
        },
        {timeout: 90000, header: {'X-Reffo-Completion-Schema': 'resume-completion-v4'}},
      );
    });
  });

  describe('processResume', () => {
    const sampleResume = `# 张三

## 工作经历
### 软件工程师 | ABC 公司 | 2020-2023
- 负责后端开发`;

    const sampleJD = `岗位名称：后端开发工程师

岗位职责：
1. 负责后端服务开发
2. 参与系统架构设计

任职要求：
1. 3 年以上后端开发经验
2. 精通 Node.js 或 Python`;

    const mockProcessResponse = {
      step1_analysis: {
        quality_score: 75,
        strengths: ['工作经历清晰'],
        weaknesses: ['缺少项目经验'],
        suggestions: ['添加项目案例'],
        capability_summary: '3 年后端开发经验',
        structured_resume: {
          personal_info: {name: '张三'},
          education: [],
          experience: [],
          projects: [],
          skills: {hard_skills: [], soft_skills: []},
        },
      } as ResumeAnalysis,
      step2_matching: {
        match_score: 80,
        hard_requirements_match: [
          {
            requirement: '3 年以上后端开发经验',
            matched: true,
            evidence: '2020-2023 在 ABC 公司担任软件工程师',
          },
        ],
        skill_match: {
          matched_skills: ['后端开发'],
          missing_skills: ['Node.js', 'Python'],
          match_percentage: 50,
        },
        experience_match: {
          years_required: 3,
          years_actual: 3,
          relevant_experience: ['后端开发'],
          match_percentage: 100,
        },
        optimization_suggestions: ['突出后端开发经验', '添加技术栈描述'],
      } as MatchingResult,
      step3_optimized_resume: `# 张三

## 工作经历
### 高级软件工程师 | ABC 公司 | 2020-2023
- 负责后端服务开发，支持日均 10 万+ 请求
- 参与系统架构设计，提升系统性能 50%`,
    };

    test('should process resume successfully', async () => {
      // Mock API 响应
      const completionDocument = createPlainCompletionDocument(mockProcessResponse.step3_optimized_resume);
      const completionContext = 'b'.repeat(64);
      mockPost.mockResolvedValue({...mockProcessResponse, step3_completion_document: completionDocument,
        step3_completion_context: completionContext});

      // 调用方法
      const result = await resumeApi.processResume(sampleResume, sampleJD);

      // 验证 API 调用
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(mockPost).toHaveBeenCalledWith('/mvp/process', {
        resume_markdown: sampleResume,
        jd_text: sampleJD,
      }, {header: {'X-Reffo-Completion-Schema': 'resume-completion-v4'}});

      // 验证返回结果结构
      expect(result).toHaveProperty('analysis');
      expect(result).toHaveProperty('matching');
      expect(result).toHaveProperty('optimized');

      // 验证分析结果
      expect(result.analysis.quality_score).toBe(75);
      expect(result.analysis.strengths).toHaveLength(1);

      // 验证匹配结果
      expect(result.matching.match_score).toBe(80);
      expect(result.matching.hard_requirements_match).toHaveLength(1);

      // 验证优化结果
      expect(result.optimized.optimized_resume).toContain('高级软件工程师');
      expect(result.optimized.completion_document).toEqual(completionDocument);
      expect(result.optimized.completion_context).toBe(completionContext);
      expect(result.optimized.changes_summary).toEqual([]);
      expect(result.optimized.improvement_score).toBe(5); // 80 - 75
    });

    test('should throw error when resume is empty', async () => {
      await expect(resumeApi.processResume('', sampleJD)).rejects.toThrow(
        '简历内容不能为空且至少需要 10 个字符',
      );

      // 不应该调用 API
      expect(mockPost).not.toHaveBeenCalled();
    });

    test('should throw error when JD is empty', async () => {
      await expect(resumeApi.processResume(sampleResume, '')).rejects.toThrow(
        'JD 内容不能为空且至少需要 10 个字符',
      );

      // 不应该调用 API
      expect(mockPost).not.toHaveBeenCalled();
    });

    test('should throw error when resume is too short', async () => {
      await expect(resumeApi.processResume('短', sampleJD)).rejects.toThrow(
        '简历内容不能为空且至少需要 10 个字符',
      );
    });

    test('should throw error when JD is too short', async () => {
      await expect(resumeApi.processResume(sampleResume, '短')).rejects.toThrow(
        'JD 内容不能为空且至少需要 10 个字符',
      );
    });

    test('should throw error when both are empty', async () => {
      await expect(resumeApi.processResume('', '')).rejects.toThrow(
        '简历内容不能为空且至少需要 10 个字符',
      );
    });

    test('should handle API error', async () => {
      // Mock API 错误
      const apiError = new RequestError('处理失败', 'PROCESS_FAILED', 500);
      mockPost.mockRejectedValue(apiError);

      // 调用方法并验证错误
      await expect(
        resumeApi.processResume(sampleResume, sampleJD),
      ).rejects.toThrow(apiError);

      // 验证 API 被调用
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    test('should handle network timeout', async () => {
      // Mock 超时错误
      const timeoutError = new RequestError('请求超时', 'TIMEOUT');
      mockPost.mockRejectedValue(timeoutError);

      // 调用方法并验证错误
      await expect(
        resumeApi.processResume(sampleResume, sampleJD),
      ).rejects.toThrow(timeoutError);
    });

    test('should accept minimum valid input lengths', async () => {
      // Mock API 响应
      mockPost.mockResolvedValue(mockProcessResponse);

      // 最小有效长度（10 个字符）
      const minResume = '1234567890';
      const minJD = 'abcdefghij';

      await resumeApi.processResume(minResume, minJD);

      // 验证 API 被调用
      expect(mockPost).toHaveBeenCalledWith('/mvp/process', {
        resume_markdown: minResume,
        jd_text: minJD,
      }, {header: {'X-Reffo-Completion-Schema': 'resume-completion-v4'}});
    });

    test('should calculate improvement score correctly', async () => {
      // Mock 不同的评分
      const customResponse = {
        ...mockProcessResponse,
        step1_analysis: {
          ...mockProcessResponse.step1_analysis,
          quality_score: 60,
        },
        step2_matching: {
          ...mockProcessResponse.step2_matching,
          match_score: 85,
        },
      };

      mockPost.mockResolvedValue(customResponse);

      const result = await resumeApi.processResume(sampleResume, sampleJD);

      // 验证改进分数计算：85 - 60 = 25
      expect(result.optimized.improvement_score).toBe(25);
    });

    test('should handle negative improvement score', async () => {
      // Mock 匹配度低于质量分的情况
      const customResponse = {
        ...mockProcessResponse,
        step1_analysis: {
          ...mockProcessResponse.step1_analysis,
          quality_score: 90,
        },
        step2_matching: {
          ...mockProcessResponse.step2_matching,
          match_score: 70,
        },
      };

      mockPost.mockResolvedValue(customResponse);

      const result = await resumeApi.processResume(sampleResume, sampleJD);

      // 验证改进分数可以为负：70 - 90 = -20
      expect(result.optimized.improvement_score).toBe(-20);
    });

    test('should normalize missing optional list fields from process response', async () => {
      const responseWithMissingLists = {
        ...mockProcessResponse,
        step1_analysis: {
          ...mockProcessResponse.step1_analysis,
          strengths: undefined,
          weaknesses: undefined,
          suggestions: undefined,
        },
        step2_matching: {
          ...mockProcessResponse.step2_matching,
          optimization_suggestions: undefined,
          skill_match: undefined,
          experience_match: undefined,
        },
      };

      mockPost.mockResolvedValue(responseWithMissingLists);

      const result = await resumeApi.processResume(sampleResume, sampleJD);

      expect(result.analysis.strengths).toEqual([]);
      expect(result.analysis.weaknesses).toEqual([]);
      expect(result.analysis.suggestions).toEqual([]);
      expect(result.matching.optimization_suggestions).toEqual([]);
      expect(result.matching.skill_match.matched_skills).toEqual([]);
      expect(result.matching.experience_match.relevant_experience).toEqual([]);
      expect(result.optimized.changes_summary).toEqual([]);
    });
  });

  describe('ResumeApi instance', () => {
    test('should create new instance', () => {
      const api = new ResumeApi();
      expect(api).toBeInstanceOf(ResumeApi);
    });

    test('should have analyzeResume method', () => {
      const api = new ResumeApi();
      expect(typeof api.analyzeResume).toBe('function');
    });

    test('should have processResume method', () => {
      const api = new ResumeApi();
      expect(typeof api.processResume).toBe('function');
    });
  });
});

describe('新版未知判断与当前稿面试边界', () => {
  const analysis: ResumeAnalysis = {quality_score: 80, strengths: [], weaknesses: [], suggestions: [], capability_summary: '',
    structured_resume: {personal_info: {name: ''}, education: [], experience: [], projects: [], skills: {hard_skills: [], soft_skills: []}}}

  test('未知分数、硬条件和经验年限不转换为0或不满足', async () => {
    mockPost.mockResolvedValue({match_score: null, score_formula_version: 'match-score-v2', score_calibration_status: 'pending',
      hard_requirements_match: {'五年经验': null}, experience_match: '日期不完整，无法核算',
      skill_match: {matched: [], missing: []}, optimization_suggestions: []})
    const matching = await new ResumeApi().matchResume(analysis, '目标岗位要求五年相关经验')
    expect(matching.match_score).toBeNull()
    expect(matching.hard_requirements_match[0].matched).toBeNull()
    expect(matching.experience_match.years_actual).toBeNull()
    expect(matching.experience_match.years_required).toBeNull()
    expect(matching.experience_match.relevant_experience).toEqual(['日期不完整，无法核算'])
  })

  test('有已保存当前稿时面试不回取原生成文本，保留精确证据引用', async () => {
    const checkpointAnalysis = {...analysis, structured_resume: {...analysis.structured_resume, _v5_context: 'checkpoint'}}
    const matching: MatchingResult = {match_score: null, hard_requirements_match: [], skill_match: {matched_skills: [], missing_skills: [], match_percentage: null},
      experience_match: {years_required: null, years_actual: null, relevant_experience: [], match_percentage: null}, optimization_suggestions: [],
      jd_structure: {basic_info: {title: '产品经理'}, hard_requirements: {required_skills: []}, responsibilities: [], tasks: [], soft_skills: [], nice_to_have: [],
        _v5_context: 'checkpoint'} as MatchingResult['jd_structure']}
    const reference = {evidence_id: 'user-fact', source_scope_id: 'scope', source_quote: '实际完成用户访谈', source_kind: 'user_fact'}
    const preparationTopics = Array.from({length: 5}, (_, index) => ({topicId: `topic-${index}`, scopeId: 'scope', subject: '访谈结果', dimensions: ['definition'], sourceEvidenceIds: ['user-fact'], sourceSpans: [], requirementIds: ['R1'], actionIds: ['A1'], sourceAssertionStatus: 'recorded', sourceStatement: '访谈记录', prompt: `准备问题${index}`, preparationFocus: '说明访谈样本与结论边界'}))
    const presentation = {version: 'interview-presentation-v1', questions: [], stories: []}
    mockPost.mockResolvedValue({presentation, preparation_topics: preparationTopics, based_on_document: {documentId: 'current', revision: 2}, questions: ['说明实际访谈方法'], story_recommendations: [{title: '访谈', background: '', result: '形成报告',
      storytelling_approach: ['说明本人负责范围'], source_references: [reference], related_requirement_ids: ['R1'], action_ids: ['A1']}], follow_up_questions: []})
    const api = new ResumeApi()
    const generated = jest.spyOn(api, 'generateOptimizedResume')
    const documentRef = {documentId: 'current', revision: 2, resolvedDigest: 'resolved'}
    const result = await api.generateInterviewSuggestions(checkpointAnalysis, matching, {optimized_resume: '# 姓名\n\n已填写当前稿内容', changes_summary: [], improvement_score: null},
      {historyId: 'history-current', documentRef})
    expect(generated).not.toHaveBeenCalled()
    expect(mockPost).toHaveBeenCalledWith('/mvp/interview', expect.objectContaining({history_id: 'history-current', document_ref: documentRef,
      optimized_resume: '# 姓名\n\n已填写当前稿内容'}), {timeout: 60000})
    expect(result.story_recommendations[0].source_references).toEqual([reference])
    expect(result.presentation).toEqual(presentation)
    expect(result.preparation_topics).toEqual(preparationTopics)
    expect(result.based_on_document).toEqual({documentId: 'current', revision: 2})
    generated.mockRestore()
  })
})
