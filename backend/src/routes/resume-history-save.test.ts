import {expect, test} from 'bun:test'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('完成保存通过真实 PUT 与持久化链路，兼容 JSONB 字段顺序并保留重试及并发保护', () => {
  const directory = mkdtempSync(join(tmpdir(), 'reffo-save-jsonb-'))
  try {
    const result = Bun.spawnSync([process.execPath, '-e', `
      import assert from 'node:assert/strict'
      import {Elysia} from 'elysia'
      import {resumeHistoryRoutes} from './src/routes/resume-history.ts'
      import {resolveRequestUser} from './src/auth/request-context.ts'
      import {resumeHistoryRepository as repo} from './src/repositories/resume-history-repository.ts'
      import {getDatabase} from './src/repositories/database.ts'
      import {V5CheckpointRepository} from './src/repositories/v5-checkpoint-repository.ts'
      import {saveCompletionBaseline} from './src/services/resume-completion-baseline.ts'
      import {applyCompletionCommand, collectGaps, COMPLETION_TEMPLATES, createCompletionDocument, serializeDraft, validateCompletionDocument} from './src/shared/resume-completion.ts'
      import {freezeActionPlan, freezeResolvedActionPlan} from './src/shared/resume-actions.ts'
      const app = new Elysia().use(resumeHistoryRoutes)
      const context = await resolveRequestUser({})
      const doc = createCompletionDocument({schemaVersion:'resume-completion-v4',documentId:'completion-save-test',revision:3,
        blocks:[{blockId:'row',kind:'bullet',prefix:'- ',segments:[
          {kind:'text',segmentId:'text',markdown:'负责需求分析',origin:'generated'},
          ...['one','two'].map(gapId=>({kind:'optional_gap_clause',gapId,detailId:gapId,template:'design_deliverable',
            ...COMPLETION_TEMPLATES.design_deliverable,retainedFacts:[],candidates:[],fill:{state:'empty'}})),
          {kind:'text',segmentId:'tail',markdown:'。',origin:'generated'}]}]})
      assert.deepEqual(validateCompletionDocument(doc).issues, undefined)
      assert.equal(collectGaps(doc).length,2)
      const plan=freezeActionPlan({planId:'plan',actions:[]})
      const resolved=freezeResolvedActionPlan({resolvedPlanId:'resolved',revision:0,basePlanId:plan.planId,baseDigest:plan.baseDigest,actions:[],bindings:[]})
      const snapshot=document=>({optimized:{optimized_resume:serializeDraft(document),completion_document:document,
        action_plan:plan,resolved_action_plan:resolved}})
      const original={id:'save-jsonb',position:'产品经理',company:'测试公司',name:'测试用户',created_at:'2026-12-02',
        quality_score:70,match_score:null,tags:[],resume_content:'测试源简历',jd_content:'测试岗位',optimized_content:serializeDraft(doc),process_result:snapshot(doc)}
      repo.save(context,{...original,server_generated:true})
      const jsonb=value=>JSON.parse(JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)
        ?Object.fromEntries(Object.keys(item).sort((a,b)=>a.length-b.length||a.localeCompare(b)).map(key=>[key,item[key]])):item))
      getDatabase().query('UPDATE resume_histories SET process_result_json=? WHERE id=?').run(JSON.stringify(jsonb(original.process_result)),original.id)
      const stored=repo.findById(context,original.id)
      assert.deepEqual(stored.process_result.optimized.completion_document,doc)
      assert.notEqual(JSON.stringify(stored.process_result.optimized.completion_document),JSON.stringify(doc))
      const expected={documentId:doc.documentId,revision:doc.revision,resolvedDigest:resolved.resolvedDigest}
      const url='http://localhost/api/v1/resume-history/'+original.id
      const put=async body=>{const response=await app.handle(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));return {status:response.status,body:await response.json()}}
      const read=async()=>{const response=await app.handle(new Request(url));assert.equal(response.status,200);return (await response.json()).data}
      const noEdit={...original,expected_document:expected,commit_id:'commit-no-edit'}
      const saved=await put(noEdit)
      assert.equal(saved.status,200,JSON.stringify(saved.body))
      assert.equal(saved.body.data.commit_ack.revision,3)
      assert.equal(collectGaps((await read()).process_result.optimized.completion_document).length,2)
      assert.deepEqual((await put(jsonb(noEdit))).body.data.commit_ack,saved.body.data.commit_ack)
      const edited=applyCompletionCommand(doc,{documentId:doc.documentId,baseRevision:3,gapId:'one',type:'fill',value:'页面原型'})
      assert.ok(edited.ok&&edited.operation)
      const update={...original,expected_document:expected,commit_id:'commit-with-edit',optimized_content:serializeDraft(edited.document),process_result:snapshot(edited.document)}
      const missing=await put(update)
      assert.equal(missing.status,409)
      assert.equal(missing.body.error.code,'RESUME_COMPLETION_MISMATCH')
      const request={...update,completion_edit:{documentId:doc.documentId,baseRevision:3,operations:[edited.operation]}}
      const accepted=await put(request)
      assert.equal(accepted.status,200,JSON.stringify(accepted.body))
      assert.equal(accepted.body.data.commit_ack.revision,4)
      assert.deepEqual((await put(jsonb(request))).body.data.commit_ack,accepted.body.data.commit_ack)
      const reused=await put({...request,company:'另一家公司'})
      assert.equal(reused.status,409)
      assert.equal(reused.body.error.code,'RESUME_COMMIT_CONFLICT')
      const stale=await put({...noEdit,commit_id:'commit-stale-edit'})
      assert.equal(stale.status,409)
      assert.equal(stale.body.error.code,'RESUME_VERSION_CONFLICT')
      const latest=await read()
      assert.equal(latest.process_result.optimized.completion_document.revision,4)
      assert.equal(latest.optimized_content,serializeDraft(edited.document))
      assert.equal(getDatabase().query('SELECT COUNT(*) AS n FROM resume_history_commits').get().n,2)

      // A failed background job left only matching, then single-step generation succeeded.
      const generated = createCompletionDocument({...doc, revision:0})
      const completionContext = await saveCompletionBaseline(context.userId, generated, {actionPlan:plan,resolvedPlan:resolved})
      const matchingStore = new V5CheckpointRepository('v5-stage-checkpoint-v1')
      const matchToken = await matchingStore.save(context.userId, {kind:'matching',completionContext})
      const seed = id => repo.save(context, {...original,id,server_generated:true,optimized_content:'',
        process_result:{matching:{jd_structure:{_v5_context:matchToken}}},
        progress:{analysis:'done',matching:'done',optimized:'failed',interview:'pending'}})
      const fill = applyCompletionCommand(generated,{documentId:generated.documentId,baseRevision:0,gapId:'one',type:'fill',value:'需求文档'})
      assert.ok(fill.ok && fill.operation)
      const submit = async (method,id,body) => {
        const path = 'http://localhost/api/v1/resume-history' + (method === 'PUT' ? '/' + id : '')
        const response = await app.handle(new Request(path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
        return {status:response.status,body:await response.json()}
      }
      const wrong = createCompletionDocument({...generated,documentId:'different-document'})
      const wrongToken = await saveCompletionBaseline(context.userId, wrong,{actionPlan:plan,resolvedPlan:resolved})
      for (const method of ['POST','PUT']) {
        const id = 'partial-' + method
        seed(id)
        const bad = {...original,id,process_result:snapshot(wrong),optimized_content:serializeDraft(wrong)}
        bad.process_result.optimized.completion_context = wrongToken
        assert.equal((await submit(method,id,bad)).status,409)
        const body = {...original,id,optimized_content:serializeDraft(fill.document),process_result:snapshot(fill.document),
          progress:{analysis:'done',matching:'done',optimized:'done',interview:'pending'},commit_id:'seed-'+method}
        assert.equal((await submit(method,id,body)).status,409)
        assert.equal(repo.findById(context,id).optimized_content,'')
        const withJournal = {...body,completion_edit:{documentId:generated.documentId,baseRevision:0,operations:[fill.operation]}}
        const saved = await submit(method,id,withJournal)
        assert.equal(saved.status,200,JSON.stringify(saved.body.error))
        assert.equal(saved.body.data.commit_ack.revision,1)
        assert.equal(saved.body.data.optimized_content,serializeDraft(fill.document))
        assert.deepEqual((await submit(method,id,withJournal)).body.data.commit_ack,saved.body.data.commit_ack)
      }
      console.log('save-jsonb-acceptance-passed')
      process.exit(0)
    `], {cwd: join(import.meta.dir, '../..'), env: {...process.env, APP_ENV: 'local', DATABASE_PROVIDER: 'sqlite',
      AUTH_REQUIRED: 'false', SQLITE_DATABASE_PATH: join(directory, 'history.sqlite')}, stdout: 'pipe', stderr: 'pipe'})
    expect({exitCode: result.exitCode, stderr: result.stderr.toString()}).toEqual({exitCode: 0, stderr: ''})
    expect(result.stdout.toString()).toContain('save-jsonb-acceptance-passed')
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})
