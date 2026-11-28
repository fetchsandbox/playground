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
function dailyFixture(day=0){
  const f=fixture(),dailyHead='e'.repeat(40),began=Date.parse('2026-11-28T17:17:00Z');
  f.policy.mode='daily';f.policy.baseline_kind='scheduled_qualification';f.policy.baseline_epoch_id=f.baseline.epoch_id;
  f.policy.daily_admission_window_seconds=3600;f.policy.allowed_manual_refs=['refs/heads/main'];
  f.policy.slots=Array.from({length:14},(_,i)=>{const d=new Date(began+i*86400000);return {at:d.toISOString(),cron:`17 17 ${d.getUTCDate()} ${d.getUTCMonth()+1} *`};});
  f.policy.epoch={id:'fixture-daily-epoch',starts_at:'2026-11-28T04:00:00Z',expires_at:new Date(began+13*86400000+5400000).toISOString()};
  f.baseline.baseline_kind='scheduled_qualification';f.baseline.execution_head_sha=headSha;
  for(const [i,b] of f.baseline.runs.entries()){
    Object.assign(b,{event:'schedule',head_branch:'main',head_sha:headSha});
    Object.assign(f.runs[b.run_id],{event:'schedule',head_sha:headSha,created_at:`2026-11-28T02:${i===0?'27':'42'}:02Z`});
  }
  const successJobs=f.successJobs;
  f.successJobs=r=>{const rows=successJobs(r);rows[0].steps.push({name:'Bind the completed attempt to the reviewed baseline',status:'completed',conclusion:'success'});return rows;};
  f.history=Array.from({length:day+1},(_,i)=>({...f.current,id:301+i,head_sha:dailyHead,created_at:new Date(began+i*86400000+2000).toISOString(),status:i===day?'in_progress':'completed',conclusion:i===day?null:'success'}));
  f.current=f.history.at(-1);Object.assign(f.context,{run_id:String(f.current.id),sha:dailyHead,schedule:f.policy.slots[day].cron});f.now=new Date(began+day*86400000+60000).toISOString();
  f.history.push(structuredClone(f.runs[101]),structuredClone(f.runs[102]));
  return f;
}
function olderManual(f,changes={}){
  const run={...f.current,id:90,event:'workflow_dispatch',run_attempt:1,status:'completed',conclusion:'failure',created_at:'2026-11-28T01:00:00Z',run_started_at:'2026-11-28T01:00:02Z',updated_at:'2026-11-28T01:01:00Z',...changes};
  f.history.push(run);f.runs[90]=run;f.jobs[90]=f.successJobs(run);
  Object.assign(f.jobs[90][0],{run_attempt:run.run_attempt,conclusion:run.conclusion,started_at:'2026-11-28T01:00:03Z',completed_at:'2026-11-28T01:01:00Z'});
  const api=f.api;
  f.api=async path=>{
    const u=new URL(path,'https://api.github.com');
    if(u.pathname.endsWith('/workflows/55/runs')){
      f.calls.push(path);const created=u.searchParams.get('created'),floor=created?.startsWith('>=')?Date.parse(created.slice(2)):-Infinity;
      const rows=f.history.filter(r=>Date.parse(r.created_at)>=floor);return {total_count:rows.length,workflow_runs:u.searchParams.get('page')==='1'?rows:[]};
    }
    return api(path);
  };
  return run;
}

test('first exact scheduled slot admits with two reviewed CI baselines and complete history',async()=>{const f=fixture(),r=await decide(f);assert.equal(r.allowed,true);assert.equal(r.slot,1);assert.deepEqual(r.candidate_ids,['201']);assert.equal(f.sourceChecks,2);assert.ok(f.calls.some(p=>p.includes('page=2')));assert.equal(r.hosted_execution_submitted,false);});
test('second genuine slot admits only after first hosted execution and artifact succeeded',async()=>{const f=second(),r=await decide(f);assert.equal(r.allowed,true);assert.equal(r.slot,2);assert.deepEqual(r.prior_eligible_run_ids,['201']);});
test('reviewed historical qualification branch remains a baseline after current dispatch becomes main only',async()=>{const f=fixture();f.policy.allowed_manual_refs=['refs/heads/main'];f.runs[101].head_branch=f.runs[102].head_branch='codex/recurring-acme-verification-20261127';assert.equal((await decide(f)).allowed,true);});
test('qualification baseline inside the history window retains predecessor validation',async()=>{
  const f=fixture();f.runs[101].created_at='2026-11-28T02:01:00Z';f.history.unshift({...f.runs[101]});const r=await decide(f);
  assert.equal(r.allowed,true);assert.deepEqual(r.prior_eligible_run_ids,['101']);assert.equal(r.prior_observations[0].classification,'hosted_steps_successful');
});
for(const [name,changed] of Object.entries({rerun:{run_attempt:2,status:'in_progress',conclusion:null},nonterminal:{status:'in_progress',conclusion:null},failed:{conclusion:'failure'}}))test(`qualification baseline lookup cannot hide later ${name} in complete epoch history`,async()=>{
  const f=fixture();f.runs[101].created_at='2026-11-28T02:01:00Z';f.history.unshift({...f.runs[101],...changed});const r=await decide(f);
  assert.equal(r.allowed,false);assert.equal(r.reason,'prior_run_not_successful');assert.deepEqual(r.prior_eligible_run_ids,['101']);
});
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

for(const day of [0,6,13])test(`daily slot ${day+1} admits with complete earlier history and genuine scheduled baselines`,async()=>{
  const f=dailyFixture(day),r=await decide(f);assert.equal(r.allowed,true);assert.equal(r.outcome,'daily_admitted');assert.equal(r.slot,day+1);assert.equal(r.utc_day,f.policy.slots[day].at.slice(0,10));assert.equal(r.remaining_automatic_candidates,13-day);assert.deepEqual(r.missing_prior_slots,[]);assert.equal(r.hosted_execution_submitted,false);
  assert.notEqual(f.baseline.execution_head_sha,f.policy.reviewed_source_commit);assert.notEqual(f.context.sha,f.baseline.execution_head_sha);assert.equal(f.sourceChecks,2);
});
const dailyControls={
 '13 slots':f=>f.policy.slots.pop(),
 '15 slots':f=>f.policy.slots.push({cron:'17 17 12 12 *',at:'2026-12-12T17:17:00Z'}),
 'nonconsecutive date':f=>{f.policy.slots[1]={cron:'17 17 30 11 *',at:'2026-11-30T17:17:00Z'};},
 'wrong UTC time':f=>{f.policy.slots[0]={cron:'18 17 28 11 *',at:'2026-11-28T17:18:00Z'};},
 'unbounded daily cron':f=>f.policy.slots[0].cron='17 17 * * *',
 'longer admission window':f=>f.policy.daily_admission_window_seconds=3601,
 'missing admission window':f=>delete f.policy.daily_admission_window_seconds,
 'extended expiry':f=>f.policy.epoch.expires_at='2027-01-01T00:00:00Z',
 'missing baseline kind':f=>delete f.policy.baseline_kind,
 'manual baseline substitution':f=>f.baseline.baseline_kind='manual_ci',
 'baseline epoch rewritten to daily epoch':f=>f.baseline.epoch_id=f.policy.epoch.id,
 'manual event recorded as qualification':f=>f.baseline.runs[0].event='workflow_dispatch',
 'manual API event despite scheduled record':f=>f.runs[101].event='workflow_dispatch',
 'baseline on non-main branch':f=>f.runs[101].head_branch='other',
 'baseline with different scheduled heads':f=>f.baseline.runs[1].head_sha='f'.repeat(40),
 'baseline API head differs from record':f=>f.runs[101].head_sha='f'.repeat(40),
 'baseline after daily epoch began':f=>f.runs[101].created_at='2026-11-28T05:00:00Z',
 'baseline missing manifest binding':f=>{f.jobs[101]=f.successJobs(f.runs[101]);f.jobs[101][0].steps.pop();},
 'rerun current daily candidate':f=>{f.context.run_attempt='2';f.current.run_attempt=2;},
 'second candidate on same UTC day':f=>f.history.push({...f.current,id:302}),
 'before daily window':f=>f.now='2026-11-28T17:16:59Z',
 'at one-hour window end':f=>f.now='2026-11-28T18:17:00Z',
 'next-day late first event':f=>{f.now='2026-11-29T17:18:00Z';f.current.created_at='2026-11-29T17:17:02Z';},
 'candidate created before its slot':f=>f.current.created_at='2026-11-28T17:16:59Z',
 'candidate timestamp in future':f=>f.current.created_at='2026-11-28T17:19:00Z',
 'current run absent from history':f=>f.history=[],
 'current history head differs from API':f=>f.history=[{...f.current,head_sha:'f'.repeat(40)}],
 'fifteen automatic candidate IDs':f=>{for(let n=1;n<15;n++)f.history.push({...f.current,id:301+n});},
 'API history unavailable':f=>f.api=async()=>{throw Error('private unavailable metadata');},
 'protected runtime source changed':f=>f.sourceCheck=async()=>{throw Error('protected_source_changed');},
};
for(const [name,mutate] of Object.entries(dailyControls))test(`daily mode holds: ${name}`,async()=>{const f=dailyFixture();mutate(f);const r=await decide(f);assert.equal(r.allowed,false,name);assert.equal(r.outcome,'held');assert.equal(r.hosted_execution_submitted,false);});
test('fifteenth day cannot become a replacement slot',async()=>{const f=dailyFixture(13);f.now='2026-12-12T17:18:00Z';f.context.schedule='17 17 12 12 *';assert.equal((await decide(f)).allowed,false);});
test('missing earlier daily tick is retained as absence in complete history',async()=>{
  const f=dailyFixture(2);f.history.splice(1,1);const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'daily_missing_prior_slot');assert.deepEqual(r.missing_prior_slots,[{expected_at:f.policy.slots[1].at,utc_day:'2026-11-29',classification:'no_run_in_complete_history'}]);
});
test('manual success cannot substitute for a missing scheduled day',async()=>{
  const f=dailyFixture(1);f.history[0].event='workflow_dispatch';const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'daily_missing_prior_slot');
});
for(const conclusion of ['failure','cancelled','timed_out','skipped',null])test(`earlier daily ${conclusion} holds later automatic execution`,async()=>{const f=dailyFixture(1);f.history[0].conclusion=conclusion;assert.equal((await decide(f)).allowed,false);});
test('earlier daily nonterminal attempt remains unknown, not reusable',async()=>{const f=dailyFixture(1);f.history[0].status='in_progress';f.history[0].conclusion=null;assert.equal((await decide(f)).allowed,false);});
test('earlier daily candidate rerun cannot restore the automatic chain',async()=>{const f=dailyFixture(1);f.history[0].run_attempt=2;assert.equal((await decide(f)).allowed,false);});
test('later successful manual execution cannot clear a failed daily day',async()=>{
  const f=dailyFixture(1);f.history[0].conclusion='failure';f.history.push({...f.history[0],id:401,event:'workflow_dispatch',conclusion:'success',created_at:'2026-11-28T19:00:00Z'});assert.equal((await decide(f)).allowed,false);
});
test('daily admission retains hold after failed manual execution in the epoch',async()=>{const f=dailyFixture();f.history.push({...f.runs[101],id:299,event:'workflow_dispatch',head_sha:f.context.sha,created_at:'2026-11-28T16:00:00Z',conclusion:'failure'});assert.equal((await decide(f)).allowed,false);});
test('daily history includes an intervening failure before daily epoch, without consuming a daily slot',async()=>{
  const f=dailyFixture(),api=f.api;
  f.history.push({...f.runs[101],id:299,event:'workflow_dispatch',head_sha:f.context.sha,created_at:'2026-11-28T03:00:00Z',conclusion:'failure'});
  f.api=async path=>{
    if(path.includes('/workflows/55/runs?')){const u=new URL(path,'https://api.github.com'),created=u.searchParams.get('created'),floor=created?Date.parse(created.slice(2)):-Infinity,rows=f.history.filter(r=>Date.parse(r.created_at)>=floor);return {total_count:rows.length,workflow_runs:u.searchParams.get('page')==='1'?rows:[]};}
    return api(path);
  };
  const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'prior_run_not_successful');assert.equal(r.history_started_at,'2026-11-28T02:27:02Z');assert.deepEqual(r.candidate_ids,['301']);
});
test('approved scheduled baselines in history do not consume daily quota or become new attempts',async()=>{
  const f=dailyFixture();const r=await decide(f);assert.equal(r.allowed,true);assert.deepEqual(r.candidate_ids,['301']);assert.deepEqual(r.prior_eligible_run_ids,[]);
});
for(const [name,change] of Object.entries({
 'missing approved row':f=>f.history=f.history.filter(r=>r.id!==101),
 'duplicate approved row':f=>f.history.push({...f.runs[101]}),
 'unreviewed baseline rerun':f=>Object.assign(f.history.find(r=>r.id===101),{run_attempt:2,status:'in_progress',conclusion:null}),
 'baseline nonterminal':f=>Object.assign(f.history.find(r=>r.id===101),{status:'in_progress',conclusion:null}),
 'baseline failed':f=>f.history.find(r=>r.id===101).conclusion='failure',
 'baseline head changed':f=>f.history.find(r=>r.id===101).head_sha='f'.repeat(40),
 'baseline event changed':f=>f.history.find(r=>r.id===101).event='workflow_dispatch',
 'baseline branch changed':f=>f.history.find(r=>r.id===101).head_branch='other',
 'baseline creation changed':f=>f.history.find(r=>r.id===101).created_at='2026-11-28T02:28:00Z',
 'baseline repository changed':f=>f.history.find(r=>r.id===101).repository.full_name='someone/playground',
}))test(`daily complete history cannot contradict earlier baseline lookup: ${name}`,async()=>{const f=dailyFixture();change(f);const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,name==='duplicate approved row'?'history_duplicate_id':'baseline_history_mismatch');});
test('successful daily predecessor without existing manifest-binding step is unknown',async()=>{const f=dailyFixture(1);f.jobs[301]=f.successJobs(f.history[0]);f.jobs[301][0].steps.pop();assert.equal((await decide(f)).allowed,false);});
test('documentation-only heads may differ across daily days while each existing manifest binding succeeds',async()=>{
  const f=dailyFixture(1);f.history[0].head_sha='f'.repeat(40);assert.equal((await decide(f)).allowed,true);
});
test('daily window is rechecked after API observation time passes',async()=>{const f=dailyFixture();let n=0;f.readNow=()=>++n===1?f.now:'2026-11-28T18:17:00Z';assert.equal((await decide(f)).reason,'daily_admission_window_closed');});
test('daily incomplete paginated history does not become a missing-slot diagnosis',async()=>{
  const f=dailyFixture(),api=f.api;f.api=async path=>{if(path.includes('/workflows/55/runs?'))return {total_count:2,workflow_runs:new URL(path,'https://api.github.com').searchParams.get('page')==='1'?[f.current]:[]};return api(path);};const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'history_incomplete');assert.equal(r.missing_prior_slots,undefined);
});
test('daily hold records an observed skipped hosted job separately from missing or unknown execution',async()=>{
  const f=dailyFixture(1);f.jobs[301]=f.successJobs(f.history[0]);Object.assign(f.jobs[301][0],{conclusion:'skipped',steps:[]});
  const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'prior_hosted_job_not_successful');
  assert.deepEqual(r.prior_observations,[{run_id:'301',run_attempt:1,head_sha:f.context.sha,event:'schedule',status:'completed',conclusion:'success',jobs_confirmed:true,classification:'hosted_job_skipped',hosted_job_count:1,hosted_status:'completed',hosted_conclusion:'skipped',execute_step_count:0}]);
});
test('daily hold records workflow failure without treating it as an application verdict',async()=>{
  const f=dailyFixture(1);f.history[0].conclusion='failure';const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.prior_observations[0].classification,'workflow_failed');assert.equal(r.prior_observations[0].conclusion,'failure');assert.equal(r.prior_observations[0].run_id,'301');
});
test('daily unavailable job lookup preserves known nonterminal run identity and no raw diagnostics',async()=>{
  const f=dailyFixture(1),api=f.api;f.history[0].status='in_progress';f.history[0].conclusion=null;
  f.api=async path=>{if(path.includes('/runs/301/attempts/'))throw Error('sensitive fixture transport diagnostics');return api(path);};
  const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.prior_observations[0].classification,'workflow_nonterminal');assert.equal(r.prior_observations[0].jobs_confirmed,false);assert.equal(r.prior_observations[0].run_id,'301');assert.equal(JSON.stringify(r).includes('sensitive'),false);
});

for(const conclusion of ['failure','success'])test(`older-created manual rerun with recent ${conclusion} cannot bypass daily history`,async()=>{
  const f=dailyFixture();olderManual(f,{run_attempt:2,run_started_at:'2026-11-28T16:00:00Z',updated_at:'2026-11-28T16:10:00Z',conclusion});
  const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'prior_run_not_successful');assert.deepEqual(r.prior_eligible_run_ids,['90']);
  assert.equal(r.prior_observations[0].history_scope,'inside_review_window');assert.ok(f.calls.filter(p=>p.includes('/workflows/55/runs?')).every(p=>!new URL(p,'https://api.github.com').searchParams.has('created')));
});
for(const started of ['2026-11-28T01:00:02Z','2026-11-28T16:00:00Z'])test(`unresolved older-created manual attempt starting ${started} holds as unknown`,async()=>{
  const f=dailyFixture();olderManual(f,{status:'in_progress',conclusion:null,run_started_at:started,updated_at:'2026-11-28T16:10:00Z'});
  const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'older_history_timing_unconfirmed');assert.equal(r.prior_observations[0].classification,'older_history_timing_unknown');
});
test('completed pre-window failure is explicitly excluded without enlarging daily quota',async()=>{
  const f=dailyFixture();olderManual(f);const r=await decide(f);assert.equal(r.allowed,true);assert.deepEqual(r.excluded_prior_run_ids,['90']);assert.deepEqual(r.prior_eligible_run_ids,[]);
  assert.equal(r.prior_observations[0].classification,'completed_before_review_window');assert.equal(r.prior_observations[0].conclusion,'failure');assert.equal(r.prior_observations[0].jobs_confirmed,false);
  assert.deepEqual(r.candidate_ids,['301']);assert.equal(r.remaining_automatic_candidates,13);assert.equal(f.calls.some(p=>p.includes('/runs/90/attempts/')),false);
});
test('updated-only crossing with complete old attempt jobs preserves an old failure outside the window',async()=>{
  const f=dailyFixture();olderManual(f,{updated_at:'2026-11-28T16:10:00Z'});const r=await decide(f);assert.equal(r.allowed,true);assert.deepEqual(r.excluded_prior_run_ids,['90']);
  assert.equal(r.prior_observations[0].classification,'completed_before_review_window');assert.equal(r.prior_observations[0].jobs_confirmed,true);assert.ok(f.calls.some(p=>p.includes('/runs/90/attempts/1/jobs?')));
});
test('older completed rerun entirely before the review window is not a new failure latch',async()=>{
  const f=dailyFixture();olderManual(f,{run_attempt:2});assert.equal((await decide(f)).allowed,true);
});
for(const completed of ['2026-11-28T02:27:02Z','2026-11-28T03:00:00Z'])test(`updated-only crossing with job completion ${completed} remains relevant`,async()=>{
  const f=dailyFixture();olderManual(f,{updated_at:'2026-11-28T16:10:00Z'});f.jobs[90][0].completed_at=completed;
  const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'prior_run_not_successful');assert.deepEqual(r.prior_eligible_run_ids,['90']);assert.equal(r.prior_observations[0].history_scope,'inside_review_window');
});
const oldTimingControls={
 'missing latest start':(f,r)=>delete r.run_started_at,
 'missing latest update':(f,r)=>delete r.updated_at,
 'invalid latest start':(f,r)=>r.run_started_at='not-a-date',
 'latest start before creation':(f,r)=>r.run_started_at='2026-11-28T00:59:59Z',
 'latest update before start':(f,r)=>r.updated_at='2026-11-28T01:00:01Z',
 'latest update in future':(f,r)=>r.updated_at='2026-11-28T18:00:00Z',
 'unknown terminal conclusion':(f,r)=>r.conclusion=null,
 'missing attempt number':(f,r)=>delete r.run_attempt,
};
for(const [name,mutate] of Object.entries(oldTimingControls))test(`older-created ambiguous run timing holds: ${name}`,async()=>{
  const f=dailyFixture(),run=olderManual(f);mutate(f,run);const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'older_history_timing_unconfirmed');assert.equal(r.prior_observations[0].classification,'older_history_timing_unknown');
});
for(const [name,times] of Object.entries({
 'non-leap February29':{created_at:'2026-02-28T01:00:00Z',run_started_at:'2026-02-29T01:00:00Z',updated_at:'2026-03-02T01:00:00Z'},
 'September31':{created_at:'2026-09-30T01:00:00Z',run_started_at:'2026-09-31T01:00:00Z',updated_at:'2026-10-02T01:00:00Z'},
 'hour24':{created_at:'2026-11-27T23:00:00Z',run_started_at:'2026-11-27T24:00:00Z',updated_at:'2026-11-28T01:00:00Z'},
}))test(`normalized impossible date cannot exclude older history: ${name}`,async()=>{
  const f=dailyFixture();olderManual(f,times);const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'older_history_timing_unconfirmed');
});
test('updated-only old job evidence also refuses an impossible normalized date',async()=>{
  const f=dailyFixture();olderManual(f,{created_at:'2026-09-30T00:00:00Z',run_started_at:'2026-09-30T01:00:00Z',updated_at:'2026-11-28T16:10:00Z'});
  Object.assign(f.jobs[90][0],{started_at:'2026-09-31T01:00:00Z',completed_at:'2026-10-02T01:00:00Z'});const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'older_history_timing_unconfirmed');
});
const oldJobControls={
 'empty inventory':f=>f.jobs[90]=[],
 'missing start':f=>delete f.jobs[90][0].started_at,
 'missing completion':f=>delete f.jobs[90][0].completed_at,
 'reversed timestamps':f=>f.jobs[90][0].completed_at='2026-11-28T01:00:02Z',
 'job before latest attempt':f=>f.jobs[90][0].started_at='2026-11-28T00:59:00Z',
 'job after latest update':f=>f.jobs[90][0].completed_at='2026-11-28T16:11:00Z',
 'nonterminal job':f=>{f.jobs[90][0].status='in_progress';f.jobs[90][0].conclusion=null;},
 'wrong run':f=>f.jobs[90][0].run_id=89,
 'wrong head':f=>f.jobs[90][0].head_sha='f'.repeat(40),
 'wrong attempt':f=>f.jobs[90][0].run_attempt=2,
 'partial second job':f=>f.jobs[90].push({...f.jobs[90][0],id:2090,completed_at:null}),
};
for(const [name,mutate] of Object.entries(oldJobControls))test(`updated-only older history cannot be excluded from partial job evidence: ${name}`,async()=>{
  const f=dailyFixture();olderManual(f,{updated_at:'2026-11-28T16:10:00Z'});mutate(f);const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'older_history_timing_unconfirmed');assert.equal(r.prior_observations[0].classification,'older_history_timing_unknown');
});
test('updated-only old history requires complete attempt-job pagination',async()=>{
  const f=dailyFixture();olderManual(f,{updated_at:'2026-11-28T16:10:00Z'});const api=f.api;
  f.api=async path=>path.includes('/runs/90/attempts/1/jobs?')?{total_count:2,jobs:new URL(path,'https://api.github.com').searchParams.get('page')==='1'?f.jobs[90]:[]}:api(path);
  const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,'history_incomplete');assert.equal(r.prior_observations[0].classification,'older_history_timing_unknown');
});
test('unfiltered daily history still refuses overflow and incomplete inventory',async()=>{
  for(const total of [1001,4]){const f=dailyFixture(),api=f.api;f.api=async path=>path.includes('/workflows/55/runs?')?{total_count:total,workflow_runs:new URL(path,'https://api.github.com').searchParams.get('page')==='1'?f.history:[]}:api(path);
    const r=await decide(f);assert.equal(r.allowed,false);assert.equal(r.reason,total===1001?'history_shape_or_limit':'history_incomplete');}
});
test('a newer successful manual run cannot clear the older-created failed rerun',async()=>{
  const f=dailyFixture();olderManual(f,{run_attempt:2,run_started_at:'2026-11-28T16:00:00Z',updated_at:'2026-11-28T16:10:00Z'});
  f.history.push({...f.runs[90],id:91,run_attempt:1,created_at:'2026-11-28T16:30:00Z',run_started_at:'2026-11-28T16:30:01Z',updated_at:'2026-11-28T16:31:00Z',conclusion:'success'});assert.equal((await decide(f)).allowed,false);
});
test('qualification keeps its original creation-range query',async()=>{
  const f=fixture(),r=await decide(f);assert.equal(r.allowed,true);assert.ok(f.calls.filter(p=>p.includes('/workflows/55/runs?')).every(p=>new URL(p,'https://api.github.com').searchParams.get('created')==='>='+f.policy.epoch.starts_at));
});
