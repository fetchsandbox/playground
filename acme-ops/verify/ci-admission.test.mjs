import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {admission,checkSource,completePages,validatePolicy,validateBaseline,validateManifestIdentity} from './ci-admission.mjs';

// Local GitHub protocol/policy fixtures only; no application verdict is computed.
const baseSha='a'.repeat(40),headSha='b'.repeat(40),sourceSha='c'.repeat(64),contractSha='d'.repeat(64);
function fixture(){
  const policy={schema_version:1,mode:'qualification',repository:'fetchsandbox/playground',workflow_path:'.github/workflows/acme-runtime-quality.yml',reviewed_source_commit:baseSha,expected_source_sha256:sourceSha,expected_contract_template_sha256:contractSha,allowed_manual_refs:['refs/heads/main','refs/heads/codex/recurring-acme-verification-20261127'],epoch:{id:'fixture-epoch',starts_at:'2026-11-28T02:00:00Z',expires_at:'2026-11-28T04:00:00Z'},slots:[{cron:'17 2 28 11 *',at:'2026-11-28T02:17:00Z'},{cron:'32 2 28 11 *',at:'2026-11-28T02:32:00Z'}],minimum_remaining_seconds:1800,baseline_evidence_file:'docs/evidence/fixture-ci-baseline.json'};
  const run=(id,extra={})=>({id,workflow_id:55,repository:{full_name:policy.repository},event:'workflow_dispatch',head_branch:'main',head_sha:baseSha,run_attempt:1,status:'completed',conclusion:'success',created_at:'2026-11-28T01:00:00Z',...extra});
  const baseline={schema_version:1,epoch_id:policy.epoch.id,reviewed_source_commit:baseSha,source_sha256:sourceSha,contract_template_sha256:contractSha,runs:[101,102].map((id,index)=>({run_id:id,run_attempt:1,head_sha:baseSha,receipt_url:`https://fetchsandbox.com/runs/fixture${index}?flow=vr_${String(index+1).repeat(32)}`,application_run_id:'vr_'+String(index+1).repeat(32),qualified:true}))};
  const current=run(201,{event:'schedule',head_sha:headSha,status:'in_progress',conclusion:null,created_at:'2026-11-28T02:17:02Z'});
  const context={repository:policy.repository,run_id:'201',run_attempt:'1',event:'schedule',sha:headSha,ref:'refs/heads/main',schedule:policy.slots[0].cron};
  const state={policy,baseline,current,context,now:'2026-11-28T02:18:00Z',history:[current],runs:{101:run(101),102:run(102)},jobs:{},calls:[],sourceChecks:0};
  state.successJobs=r=>[{id:r.id+1000,run_id:r.id,head_sha:r.head_sha,name:'hosted-duplicate-charge',status:'completed',conclusion:'success',steps:[{name:'Execute the existing duplicate-charge contract once',status:'completed',conclusion:'success'},{name:"Retain this attempt's reviewed artifact types",status:'completed',conclusion:'success'}]}];
  state.api=async path=>{
    state.calls.push(path);const url=new URL(path,'https://api.github.com'),p=url.pathname;
    if(p.endsWith('/workflows/55'))return {id:55,path:policy.workflow_path};
    if(p.endsWith('/workflows/55/runs'))return {total_count:state.history.length,workflow_runs:url.searchParams.get('page')==='1'?state.history:[]};
    const jobs=p.match(/\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/);
    if(jobs){const r=state.runs[jobs[1]]??state.history.find(r=>String(r.id)===jobs[1]);const rows=state.jobs[jobs[1]]??state.successJobs(r);return {total_count:rows.length,jobs:url.searchParams.get('page')==='1'?rows:[]};}
    const found=p.match(/\/runs\/(\d+)$/);
    if(found)return found[1]===String(state.current.id)?state.current:state.runs[found[1]];
    throw Error('unexpected_fixture_request');
  };
  state.sourceCheck=async()=>{state.sourceChecks++;};state.readBaseline=async()=>state.baseline;
  return state;
}
async function decide(f){return admission(f);}
function second(){const f=fixture();f.history=[{...f.current,status:'completed',conclusion:'success'}, {...f.current,id:202,created_at:'2026-11-28T02:32:03Z'}];f.current=f.history[1];f.context={...f.context,run_id:'202',schedule:f.policy.slots[1].cron};f.now='2026-11-28T02:33:00Z';return f;}

test('first exact scheduled slot admits with two reviewed CI baselines and complete history',async()=>{const f=fixture(),r=await decide(f);assert.equal(r.allowed,true);assert.equal(r.slot,1);assert.deepEqual(r.candidate_ids,['201']);assert.equal(f.sourceChecks,2);assert.ok(f.calls.some(p=>p.includes('page=2')));assert.equal(r.hosted_execution_submitted,false);});
test('second genuine slot admits only after first hosted execution and artifact succeeded',async()=>{const f=second(),r=await decide(f);assert.equal(r.allowed,true);assert.equal(r.slot,2);assert.deepEqual(r.prior_eligible_run_ids,['201']);});
test('reviewed historical qualification branch remains a baseline after current dispatch becomes main only',async()=>{const f=fixture();f.policy.allowed_manual_refs=['refs/heads/main'];f.runs[101].head_branch=f.runs[102].head_branch='codex/recurring-acme-verification-20261127';assert.equal((await decide(f)).allowed,true);});
test('manual qualification dispatch remains explicit and does not use scheduled execution quota',async()=>{const f=fixture();f.policy.mode='off';f.context.event=f.current.event='workflow_dispatch';f.context.ref='refs/heads/codex/recurring-acme-verification-20261127';f.current.head_branch='codex/recurring-acme-verification-20261127';const r=await decide(f);assert.equal(r.allowed,true);assert.equal(r.outcome,'manual_admitted');assert.equal(f.calls.length,2);});
const controls={
 'non-main scheduled ref':f=>{f.context.ref='refs/heads/other';f.current.head_branch='other';},
 'scheduled rerun':f=>{f.context.run_attempt='2';f.current.run_attempt=2;},
 'unknown schedule expression':f=>f.context.schedule='*/5 * * * *',
 'schedule before absolute slot':f=>f.now='2026-11-28T02:16:59Z',
 'expired qualification window':f=>f.now='2026-11-28T04:00:01Z',
 'insufficient cleanup time remaining':f=>f.now='2026-11-28T03:31:00Z',
 'schedule disabled':f=>f.policy.mode='off',
 'unapproved event':f=>{f.context.event='push';f.current.event='push';},
 'wrong repository':f=>f.context.repository='someone/playground',
 'untrusted current event':f=>f.current.event='workflow_dispatch',
 'untrusted current commit':f=>f.current.head_sha='e'.repeat(40),
 'wrong source baseline':f=>f.baseline.source_sha256='e'.repeat(64),
 'wrong contract baseline':f=>f.baseline.contract_template_sha256='e'.repeat(64),
 'unreviewed baseline':f=>f.baseline.runs[0].qualified=false,
 'duplicate baseline run':f=>f.baseline.runs[1].run_id=f.baseline.runs[0].run_id,
 'duplicate application receipt identity':f=>f.baseline.runs[1].application_run_id=f.baseline.runs[0].application_run_id,
 'missing baseline receipt':f=>delete f.baseline.runs[0].receipt_url,
 'baseline latest rerun not reviewed':f=>f.runs[101].run_attempt=2,
 'baseline run failure':f=>f.runs[101].conclusion='failure',
 'baseline hosted job skipped':f=>{f.jobs[101]=f.successJobs(f.runs[101]);f.jobs[101][0].conclusion='skipped';},
 'baseline proof step skipped':f=>{f.jobs[101]=f.successJobs(f.runs[101]);f.jobs[101][0].steps[0].conclusion='skipped';},
 'baseline artifact step missing':f=>{f.jobs[101]=f.successJobs(f.runs[101]);f.jobs[101][0].steps.pop();},
 'current missing from history':f=>f.history=[],
 'third scheduled candidate':f=>f.history.push({...f.current,id:202},{...f.current,id:203}),
 'changed head within epoch':f=>f.history.push({...f.current,id:202,head_sha:'e'.repeat(40)}),
 'earlier candidate rerun':f=>f.history.push({...f.current,id:200,run_attempt:2}),
 'old row mixed into filtered history':f=>f.history.push({...f.current,id:190,created_at:'2026-11-27T01:00:00Z'}),
 'second cron cannot be first candidate':f=>{f.context.schedule=f.policy.slots[1].cron;f.now='2026-11-28T02:33:00Z';},
 'API unavailable':f=>f.api=async()=>{throw Error('network failure with private diagnostics');},
 'source changed':f=>f.sourceCheck=async()=>{throw Error('protected_source_changed');},
};
for(const [name,mutate] of Object.entries(controls))test(`holds scheduled execution: ${name}`,async()=>{const f=fixture();mutate(f);const r=await decide(f);assert.equal(r.allowed,false,name);assert.equal(r.outcome,'held');assert.equal(r.hosted_execution_submitted,false);assert.equal(JSON.stringify(r).includes('private diagnostics'),false);});
for(const conclusion of ['failure','cancelled','timed_out','skipped',null])test(`prior hosted ${conclusion} latches automatic hold`,async()=>{const f=second();f.history[0].conclusion=conclusion;assert.equal((await decide(f)).allowed,false);});
test('nonterminal previous attempt cannot be replaced with an older successful baseline',async()=>{const f=second();f.history[0].status='in_progress';assert.equal((await decide(f)).allowed,false);});
test('overall successful run with missing hosted job holds',async()=>{const f=second();f.jobs[201]=[];assert.equal((await decide(f)).allowed,false);});
test('failed manual hosted attempt after epoch holds scheduled execution',async()=>{const f=fixture();f.history.unshift({...f.runs[101],id:190,created_at:'2026-11-28T02:01:00Z',conclusion:'failure'});assert.equal((await decide(f)).allowed,false);});
test('later manual success does not erase an earlier eligible failed attempt',async()=>{const f=fixture();f.history.unshift({...f.runs[101],id:190,created_at:'2026-11-28T02:01:00Z',conclusion:'failure'},{...f.runs[102],id:191,created_at:'2026-11-28T02:02:00Z'});assert.equal((await decide(f)).allowed,false);});
test('higher-ID manual failure completed before admission cannot bypass automatic hold',async()=>{const f=fixture();f.history.push({...f.runs[101],id:202,created_at:'2026-11-28T02:17:30Z',conclusion:'failure'});const r=await decide(f);assert.equal(r.allowed,false);assert.deepEqual(r.prior_eligible_run_ids,['202']);});
test('higher-ID already-started attempt with unknown completion holds',async()=>{const f=fixture();f.history.push({...f.runs[101],id:202,created_at:'2026-11-28T02:17:30Z',status:'in_progress',conclusion:null});const r=await decide(f);assert.equal(r.allowed,false);assert.deepEqual(r.prior_eligible_run_ids,['202']);});
test('later queued qualification candidate with confirmed unstarted hosted job does not block first slot',async()=>{
  const f=fixture(),later={...f.current,id:202,created_at:'2026-11-28T02:32:02Z'};f.history.push(later);f.now='2026-11-28T02:33:00Z';
  f.jobs[202]=[{id:1202,run_id:202,head_sha:headSha,name:'hosted-duplicate-charge',status:'queued',conclusion:null,started_at:null,completed_at:null,steps:[]},{id:2202,run_id:202,head_sha:headSha,name:'runtime-quality',status:'completed',conclusion:'success',started_at:'2026-11-28T02:32:03Z',completed_at:'2026-11-28T02:32:30Z'}];
  const r=await decide(f);assert.equal(r.allowed,true);assert.deepEqual(r.future_unstarted_run_ids,['202']);assert.deepEqual(r.prior_eligible_run_ids,[]);
});
test('later queued label with evidence of a started hosted job remains unknown and holds',async()=>{
  const f=fixture(),later={...f.current,id:202,created_at:'2026-11-28T02:32:02Z'};f.history.push(later);f.now='2026-11-28T02:33:00Z';
  f.jobs[202]=[{id:1202,run_id:202,head_sha:headSha,name:'hosted-duplicate-charge',status:'queued',conclusion:null,started_at:'2026-11-28T02:32:03Z',completed_at:null,steps:[]}];
  assert.equal((await decide(f)).allowed,false);
});
for(const conclusion of ['failure','cancelled','timed_out','skipped',null])test(`queued hosted candidate cannot hide completed prerequisite ${conclusion}`,async()=>{
  const f=fixture();f.history.push({...f.current,id:202,created_at:'2026-11-28T02:32:02Z'});f.now='2026-11-28T02:33:00Z';
  f.jobs[202]=[{id:1202,run_id:202,head_sha:headSha,name:'hosted-duplicate-charge',status:'queued',conclusion:null,started_at:null,completed_at:null,steps:[]},{id:2202,run_id:202,head_sha:headSha,name:'runtime-quality',status:'completed',conclusion,started_at:'2026-11-28T02:32:03Z',completed_at:'2026-11-28T02:32:30Z'}];
  const r=await decide(f);assert.equal(r.allowed,false);assert.deepEqual(r.future_unstarted_run_ids,[]);
});
test('removing historical qualification branch from current dispatch permission does not hide its later failure',async()=>{
  const f=fixture(),branch='codex/recurring-acme-verification-20261127';f.policy.allowed_manual_refs=['refs/heads/main'];f.runs[101].head_branch=f.runs[102].head_branch=branch;
  f.history.push({...f.runs[101],id:202,created_at:'2026-11-28T02:17:30Z',conclusion:'failure'});assert.equal((await decide(f)).allowed,false);
});
test('deadline is rechecked after slow API reads',async()=>{const f=fixture();let reads=0;f.readNow=()=>++reads===1?f.now:'2026-11-28T03:59:00Z';assert.equal((await decide(f)).reason,'qualification_window_closed');});
test('source is rechecked immediately before admission',async()=>{const f=fixture();f.sourceCheck=async()=>{if(++f.sourceChecks===2)throw Error('protected_source_dirty');};assert.equal((await decide(f)).reason,'protected_source_dirty');});

test('history pagination requires an empty page after the complete total',async()=>{const calls=[];const rows=Array.from({length:101},(_,i)=>({id:i+1}));const out=await completePages(async page=>{calls.push(page);return {total_count:101,workflow_runs:rows.slice((page-1)*100,page*100)};},'workflow_runs');assert.equal(out.length,101);assert.deepEqual(calls,[1,2,3]);});
for(const [name,pages] of Object.entries({
 truncated:[{total_count:2,jobs:[{id:1}]},{total_count:2,jobs:[]}],
 duplicate:[{total_count:2,jobs:[{id:1},{id:1}]},{total_count:2,jobs:[]}],
 changing:[{total_count:1,jobs:[{id:1}]},{total_count:2,jobs:[]}],
 capped:[{total_count:1001,jobs:[]}],
 excess:[{total_count:1,jobs:[{id:1}]},{total_count:1,jobs:[{id:2}]}],
}))test(`incomplete history holds: ${name}`,async()=>{await assert.rejects(completePages(async page=>pages[page-1],'jobs'));});
test('qualification policy rejects repeating cron and non-UTC or reversed window',()=>{for(const mutate of [p=>p.slots[0].cron='*/5 * * * *',p=>p.slots[0].at='2026-11-28T02:17:00-08:00',p=>p.epoch.expires_at=p.epoch.starts_at,p=>p.slots.reverse(),p=>p.minimum_remaining_seconds=0]){const p=fixture().policy;mutate(p);assert.throws(()=>validatePolicy(p));}});
test('reviewed public CI baseline has compatible admission metadata, without rejudging business checks',()=>{
  const b=JSON.parse(readFileSync(new URL('../../docs/evidence/duplicate-charge-ci-20261127.json',import.meta.url),'utf8'));
  const p=fixture().policy;p.epoch.id=b.epoch_id;p.reviewed_source_commit=b.reviewed_source_commit;p.expected_source_sha256=b.source_sha256;p.expected_contract_template_sha256=b.contract_template_sha256;
  assert.doesNotThrow(()=>validateBaseline(b,p));
});
test('existing runner manifest matches reviewed source and template identities',()=>{assert.equal(validateManifestIdentity({source_dirty:false,source_sha256:sourceSha,contract_template_sha256:contractSha},fixture().policy),true);});
for(const [name,change] of Object.entries({source:m=>m.source_sha256='e'.repeat(64),template:m=>m.contract_template_sha256='e'.repeat(64),dirty:m=>m.source_dirty=true,'missing clean flag':m=>delete m.source_dirty,'string clean flag':m=>m.source_dirty='false','missing source':m=>delete m.source_sha256,'missing template':m=>delete m.contract_template_sha256}))test(`existing manifest identity refuses ${name}`,()=>{const m={source_dirty:false,source_sha256:sourceSha,contract_template_sha256:contractSha};change(m);assert.throws(()=>validateManifestIdentity(m,fixture().policy));});
test('absent runner manifest cannot establish source identity',()=>{assert.throws(()=>validateManifestIdentity(null,fixture().policy));});

test('real git source gate allows CI policy edits and refuses protected runtime drift',t=>{
  const dir=mkdtempSync(join(tmpdir(),'acme-admission-git-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=args=>execFileSync('git',args,{cwd:dir,encoding:'utf8',env:{PATH:process.env.PATH,HOME:dir,GIT_CONFIG_NOSYSTEM:'1'}}).trim();
  git(['init','-q']);git(['config','user.name','Local fixture']);git(['config','user.email','fixture@example.invalid']);mkdirSync(join(dir,'acme-ops/src'),{recursive:true});writeFileSync(join(dir,'acme-ops/src/main.ts'),'fixture source');git(['add','.']);git(['commit','-qm','baseline']);const baseline=git(['rev-parse','HEAD']);
  mkdirSync(join(dir,'acme-ops/verify'));writeFileSync(join(dir,'acme-ops/verify/ci-admission.mjs'),'fixture policy only');git(['add','.']);git(['commit','-qm','policy']);const current=git(['rev-parse','HEAD']);assert.doesNotThrow(()=>checkSource(dir,baseline,current));
  writeFileSync(join(dir,'acme-ops/tsconfig.json'),'{}');assert.throws(()=>checkSource(dir,baseline,current),/protected_source_dirty/);rmSync(join(dir,'acme-ops/tsconfig.json'));
  writeFileSync(join(dir,'acme-ops/src/main.ts'),'changed');assert.throws(()=>checkSource(dir,baseline,current),/protected_source_dirty/);git(['add','.']);git(['commit','-qm','runtime changed']);assert.throws(()=>checkSource(dir,baseline,git(['rev-parse','HEAD'])),/protected_source_changed/);
});
test('CLI setup failure retains safe admission artifact and explicit false output',t=>{
  const dir=mkdtempSync(join(tmpdir(),'acme-admission-cli-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const out=join(dir,'admission.json'),outputs=join(dir,'outputs');
  const r=spawnSync(process.execPath,[fileURLToPath(new URL('./ci-admission.mjs',import.meta.url))],{env:{PATH:dirname(process.execPath),ACME_ADMISSION_POLICY_FILE:join(dir,'missing.json'),ACME_ADMISSION_OUT:out,GITHUB_OUTPUT:outputs,GITHUB_TOKEN:'synthetic-never-persist-this-token'},encoding:'utf8'});
  assert.equal(r.status,2);const record=JSON.parse(readFileSync(out,'utf8'));assert.equal(record.allowed,false);assert.equal(record.reason,'policy_or_context_unavailable');assert.equal(readFileSync(outputs,'utf8'),'allowed=false\nadmission_outcome=held\n');assert.equal((readFileSync(out,'utf8')+r.stdout+r.stderr).includes('synthetic-never-persist-this-token'),false);
});
test('CLI GitHub API failure persists held outcome without token or transport diagnostics',t=>{
  const dir=mkdtempSync(join(tmpdir(),'acme-admission-api-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const f=fixture(),policyFile=join(dir,'policy.json'),eventFile=join(dir,'event.json'),instrument=join(dir,'no-network.mjs'),out=join(dir,'admission.json'),outputs=join(dir,'outputs');
  writeFileSync(policyFile,JSON.stringify(f.policy));writeFileSync(eventFile,JSON.stringify({schedule:f.context.schedule}));
  writeFileSync(instrument,"globalThis.fetch=async()=>{throw Error('private controlled transport failure');};");
  const r=spawnSync(process.execPath,['--import',instrument,fileURLToPath(new URL('./ci-admission.mjs',import.meta.url))],{env:{PATH:dirname(process.execPath),ACME_ADMISSION_POLICY_FILE:policyFile,ACME_ADMISSION_OUT:out,GITHUB_OUTPUT:outputs,GITHUB_EVENT_PATH:eventFile,GITHUB_EVENT_NAME:f.context.event,GITHUB_REPOSITORY:f.context.repository,GITHUB_RUN_ID:f.context.run_id,GITHUB_RUN_ATTEMPT:f.context.run_attempt,GITHUB_SHA:f.context.sha,GITHUB_REF:f.context.ref,GITHUB_TOKEN:'synthetic-private-token'},encoding:'utf8'});
  assert.equal(r.status,2);const record=JSON.parse(readFileSync(out,'utf8'));assert.equal(record.allowed,false);assert.equal(record.reason,'github_or_setup_unavailable');assert.equal(readFileSync(outputs,'utf8'),'allowed=false\nadmission_outcome=held\n');
  const retained=readFileSync(out,'utf8')+r.stdout+r.stderr;assert.equal(retained.includes('synthetic-private-token'),false);assert.equal(retained.includes('private controlled transport failure'),false);
});
