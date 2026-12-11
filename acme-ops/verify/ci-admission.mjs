#!/usr/bin/env node
// GitHub execution admission only. The existing runner owns application verdicts.
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,appendFileSync,mkdirSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const REPOSITORY='fetchsandbox/playground';
const WORKFLOW='.github/workflows/acme-runtime-quality.yml';
const HOSTED_JOB='hosted-duplicate-charge';
const EXECUTE_STEP='Execute the existing duplicate-charge contract once';
const ARTIFACT_STEP="Retain this attempt's reviewed artifact types";
const IDENTITY_STEP='Bind the completed attempt to the reviewed baseline';
export const PROTECTED_SOURCE_PATHS=['acme-ops/src','acme-ops/package.json','acme-ops/package-lock.json','acme-ops/tsconfig.json','acme-ops/verify/relay-proof.mjs','acme-ops/verify/runtime-start.mjs','acme-ops/verify/contracts/lib.mjs','acme-ops/verify/contracts/duplicate-charge-remediation.mjs'];
const check=(value,code)=>{if(!value)throw new Error(code);};
const iso=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)&&Number.isFinite(Date.parse(value));
const id=value=>/^[1-9]\d*$/.test(String(value));
const sha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const first=value=>Number(value)===1;

export function validatePolicy(policy) {
  check(policy?.schema_version===1&&['off','qualification','daily'].includes(policy.mode),'policy_invalid');
  check(policy.repository===REPOSITORY&&policy.workflow_path===WORKFLOW,'policy_target_invalid');
  check(sha(policy.reviewed_source_commit),'policy_source_invalid');
  check(Array.isArray(policy.allowed_manual_refs)&&policy.allowed_manual_refs.length>0&&policy.allowed_manual_refs.every(r=>r==='refs/heads/main'||/^refs\/heads\/codex\/recurring-acme-verification-\d{8}$/.test(r)),'policy_manual_refs_invalid');
  if(policy.mode==='off')return;
  check(digest(policy.expected_source_sha256)&&digest(policy.expected_contract_template_sha256),'policy_identity_invalid');
  check(typeof policy.epoch?.id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(policy.epoch.id)&&iso(policy.epoch.starts_at)&&iso(policy.epoch.expires_at)&&Date.parse(policy.epoch.starts_at)<Date.parse(policy.epoch.expires_at),'policy_epoch_invalid');
  check(Number.isInteger(policy.minimum_remaining_seconds)&&policy.minimum_remaining_seconds>=1590&&policy.minimum_remaining_seconds<=2100,'policy_budget_invalid');
  check(Array.isArray(policy.slots)&&policy.slots.length===(policy.mode==='daily'?14:2),'policy_slots_invalid');
  for(const slot of policy.slots){
    check(iso(slot.at)&&Date.parse(slot.at)>=Date.parse(policy.epoch.starts_at)&&Date.parse(slot.at)<Date.parse(policy.epoch.expires_at),'policy_slot_time_invalid');
    const d=new Date(slot.at),cron=`${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth()+1} *`;
    check(slot.cron===cron&&d.getUTCSeconds()===0&&d.getUTCMilliseconds()===0,'policy_cron_invalid');
  }
  check(new Set(policy.slots.map(s=>s.cron)).size===policy.slots.length&&policy.slots.every((s,i)=>i===0||Date.parse(s.at)>Date.parse(policy.slots[i-1].at)),'policy_slot_order_invalid');
  if(policy.mode==='daily'){
    check(policy.baseline_kind==='scheduled_qualification'&&typeof policy.baseline_epoch_id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(policy.baseline_epoch_id)&&policy.baseline_epoch_id!==policy.epoch.id,'policy_daily_baseline_invalid');
    check(policy.daily_admission_window_seconds===3600,'policy_daily_window_invalid');
    check(policy.slots.every((s,i)=>s.at.slice(11,19)==='17:17:00'&&new Date(s.at).toISOString().slice(0,19)===s.at.slice(0,19)&&(i===0||Date.parse(s.at)-Date.parse(policy.slots[i-1].at)===86400000)),'policy_daily_slots_invalid');
    const end=Date.parse(policy.slots.at(-1).at)+(3600+policy.minimum_remaining_seconds)*1000;
    check(Date.parse(policy.epoch.expires_at)===end,'policy_daily_expiry_invalid');
  }
  check(typeof policy.baseline_evidence_file==='string'&&/^docs\/evidence\/[a-zA-Z0-9_./-]+\.json$/.test(policy.baseline_evidence_file)&&!policy.baseline_evidence_file.split('/').includes('..'),'policy_baseline_path_invalid');
}

export function validateBaseline(baseline,policy) {
  const daily=policy.mode==='daily';
  check(baseline?.schema_version===1&&baseline.epoch_id===(daily?policy.baseline_epoch_id:policy.epoch.id),'baseline_epoch_mismatch');
  check(baseline.reviewed_source_commit===policy.reviewed_source_commit&&baseline.source_sha256===policy.expected_source_sha256&&baseline.contract_template_sha256===policy.expected_contract_template_sha256,'baseline_identity_mismatch');
  check(Array.isArray(baseline.runs)&&baseline.runs.length===2,'baseline_inventory_invalid');
  if(daily)check(baseline.baseline_kind==='scheduled_qualification'&&sha(baseline.execution_head_sha),'baseline_scheduled_identity_invalid');
  for(const r of baseline.runs){
    check(id(r.run_id)&&first(r.run_attempt)&&r.head_sha===(daily?baseline.execution_head_sha:policy.reviewed_source_commit)&&r.qualified===true,'baseline_run_invalid');
    if(daily)check(r.event==='schedule'&&r.head_branch==='main','baseline_scheduled_event_invalid');
    check(typeof r.application_run_id==='string'&&/^vr_[a-f0-9]{32}$/.test(r.application_run_id),'baseline_application_id_invalid');
    let url;try{url=new URL(r.receipt_url);}catch{throw Error('baseline_receipt_invalid');}
    check(url.origin==='https://fetchsandbox.com'&&!url.username&&!url.password&&/^\/runs\/[a-zA-Z0-9_-]+$/.test(url.pathname)&&url.searchParams.get('flow')===r.application_run_id&&[...url.searchParams.keys()].length===1&&!url.hash,'baseline_receipt_invalid');
  }
  for(const key of ['run_id','application_run_id','receipt_url'])check(new Set(baseline.runs.map(r=>String(r[key]))).size===2,'baseline_duplicate_identity');
}

// Compare the existing runner's own retained identities; do not fingerprint or
// evaluate the application a second time in CI admission.
export function validateManifestIdentity(manifest,policy) {
  check(digest(policy?.expected_source_sha256)&&digest(policy?.expected_contract_template_sha256),'policy_identity_invalid');
  check(manifest?.source_dirty===false,'manifest_source_not_clean');
  check(manifest.source_sha256===policy.expected_source_sha256,'manifest_source_mismatch');
  check(manifest.contract_template_sha256===policy.expected_contract_template_sha256,'manifest_contract_mismatch');
  return true;
}

export function validateHostedSuccess(run,jobs,{headSha,runAttempt=1,requireManifestIdentity=false}={}) {
  check(run?.status==='completed'&&run.conclusion==='success'&&Number(run.run_attempt)===Number(runAttempt),'prior_run_not_successful');
  if(headSha)check(run.head_sha===headSha,'prior_source_mismatch');
  check(Array.isArray(jobs),'prior_jobs_unavailable');
  const hosted=jobs.filter(j=>j.name===HOSTED_JOB);
  check(hosted.length===1&&hosted[0].status==='completed'&&hosted[0].conclusion==='success','prior_hosted_job_not_successful');
  check(Number(hosted[0].run_id)===Number(run.id)&&hosted[0].head_sha===run.head_sha,'prior_job_identity_mismatch');
  for(const name of [EXECUTE_STEP,ARTIFACT_STEP,...(requireManifestIdentity?[IDENTITY_STEP]:[])]){
    const steps=hosted[0].steps?.filter(s=>s.name===name);
    check(steps?.length===1&&steps[0].status==='completed'&&steps[0].conclusion==='success','prior_hosted_step_not_successful');
  }
}

function futureUnstarted(run,jobs,current) {
  if(Date.parse(run.created_at)<Date.parse(current.created_at)||run.conclusion!==null||!['queued','waiting','pending','requested','in_progress'].includes(run.status))return false;
  check(jobs.every(j=>Number(j.run_id)===Number(run.id)&&j.head_sha===run.head_sha),'future_job_identity_mismatch');
  // A queued hosted job cannot hide an already failed prerequisite while the
  // workflow's aggregate conclusion is still catching up.
  if(jobs.some(j=>(j.conclusion!==null&&j.conclusion!=='success')||(j.status==='completed'&&j.conclusion!=='success')))return false;
  const hosted=jobs.filter(j=>j.name===HOSTED_JOB);
  if(hosted.length===0)return ['queued','waiting','pending','requested'].includes(run.status)&&jobs.every(j=>j.started_at===null&&j.conclusion===null);
  return hosted.length===1&&['queued','waiting','pending'].includes(hosted[0].status)&&hosted[0].started_at===null&&hosted[0].completed_at===null&&hosted[0].conclusion===null;
}

// Only GitHub lifecycle labels and identities are retained here. These labels
// describe admission history, never the application's business verdict.
function priorObservation(run,jobs=null) {
  const status=v=>['queued','waiting','pending','requested','in_progress','completed'].includes(v)?v:null;
  const conclusion=v=>['success','failure','neutral','cancelled','skipped','timed_out','action_required','stale','startup_failure'].includes(v)?v:null;
  const out={run_id:String(run.id),run_attempt:Number.isSafeInteger(Number(run.run_attempt))?Number(run.run_attempt):null,head_sha:sha(run.head_sha)?run.head_sha:null,event:['schedule','workflow_dispatch'].includes(run.event)?run.event:null,status:status(run.status),conclusion:conclusion(run.conclusion),jobs_confirmed:Array.isArray(jobs),classification:run.status==='completed'?'workflow_completion_unconfirmed':'workflow_nonterminal'};
  if(run.status==='completed'&&['failure','cancelled','timed_out','startup_failure'].includes(run.conclusion))out.classification='workflow_failed';
  if(Array.isArray(jobs)){
    const hosted=jobs.filter(j=>j.name===HOSTED_JOB);out.hosted_job_count=hosted.length;
    if(hosted.length===1){
      out.hosted_status=status(hosted[0].status);out.hosted_conclusion=conclusion(hosted[0].conclusion);
      const execute=hosted[0].steps?.filter(s=>s.name===EXECUTE_STEP)??[];
      out.execute_step_count=execute.length;
      if(execute.length===1){out.execute_status=status(execute[0].status);out.execute_conclusion=conclusion(execute[0].conclusion);}
      if(hosted[0].status==='completed'&&hosted[0].conclusion==='skipped')out.classification='hosted_job_skipped';
    }
  }
  return out;
}

// A run's creation time does not move when it is re-run. Inspect the latest
// attempt before excluding older history from the daily failure latch.
function olderDailyHistoryScope(run,jobs,startedAt,now) {
  const validConclusion=v=>['success','failure','neutral','cancelled','skipped','timed_out','action_required','stale','startup_failure'].includes(v);
  const validTime=v=>iso(v)&&new Date(v).toISOString()===(v.includes('.')?v:v.replace('Z','.000Z'));
  const known=condition=>check(condition,'older_history_timing_unconfirmed');
  known([run.created_at,run.run_started_at,run.updated_at,startedAt,now].every(validTime));
  const created=Date.parse(run.created_at),started=Date.parse(run.run_started_at),updated=Date.parse(run.updated_at),boundary=Date.parse(startedAt),observed=Date.parse(now);
  known(created<=started&&started<=updated&&updated<=observed&&Number.isInteger(run.run_attempt)&&run.run_attempt>=1);
  known(run.status==='completed'&&validConclusion(run.conclusion));
  if(started>=boundary)return 'inside_review_window';
  if(updated<boundary)return 'outside_review_window';
  // updated_at is not an execution timestamp. An updated-only crossing needs
  // the complete latest-attempt job inventory, not a guessed new execution.
  if(jobs===undefined)return 'inspect_jobs';
  known(Array.isArray(jobs)&&jobs.length>0);
  for(const job of jobs){
    known(Number(job.run_id)===Number(run.id)&&job.head_sha===run.head_sha&&(job.run_attempt===undefined||job.run_attempt===run.run_attempt));
    known(job.status==='completed'&&validConclusion(job.conclusion)&&validTime(job.started_at)&&validTime(job.completed_at));
    known(Date.parse(job.started_at)>=started&&Date.parse(job.started_at)<=Date.parse(job.completed_at)&&Date.parse(job.completed_at)<=updated);
  }
  return jobs.every(j=>Date.parse(j.completed_at)<boundary)?'outside_review_window':'inside_review_window';
}

// Read one bounded, internally consistent snapshot; never treat a truncated page
// or a success-only history search as a fresh execution budget.
export async function completePages(getPage,key) {
  const rows=[];let total;
  for(let page=1;page<=11;page++){
    const result=await getPage(page);
    check(Number.isInteger(result?.total_count)&&result.total_count>=0&&result.total_count<=1000&&Array.isArray(result[key]),'history_shape_or_limit');
    if(total===undefined)total=result.total_count;
    check(result.total_count===total,'history_changed_during_read');
    if(result[key].length===0){check(rows.length===total,'history_incomplete');check(new Set(rows.map(r=>String(r.id))).size===rows.length,'history_duplicate_id');return rows;}
    check(result[key].length<=100&&rows.length<total,'history_excess_rows');
    rows.push(...result[key]);check(rows.length<=total,'history_excess_rows');
  }
  throw Error('history_pagination_unconfirmed');
}

export function qualificationCandidates({context,policy,current,history,now}) {
  check(iso(now),'clock_invalid');
  const time=Date.parse(now),start=Date.parse(policy.epoch.starts_at),end=Date.parse(policy.epoch.expires_at);
  check(time>=start&&time+policy.minimum_remaining_seconds*1000<=end,'qualification_window_closed');
  check(first(context.run_attempt)&&first(current.run_attempt),'scheduled_rerun_refused');
  check(context.ref==='refs/heads/main'&&current.head_branch==='main','scheduled_ref_refused');
  const slot=policy.slots.findIndex(s=>s.cron===context.schedule);
  check(slot>=0&&time>=Date.parse(policy.slots[slot].at),'scheduled_slot_refused');
  const candidates=history.filter(r=>r.event==='schedule'&&r.head_branch==='main'&&Date.parse(r.created_at)>=start);
  check(candidates.length>0&&candidates.length<=2,'qualification_candidate_budget');
  check(candidates.every(r=>iso(r.created_at)&&Date.parse(r.created_at)<end&&first(r.run_attempt)&&r.head_sha===current.head_sha),'qualification_candidate_identity');
  candidates.sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||(BigInt(a.id)<BigInt(b.id)?-1:1));
  const ordinal=candidates.findIndex(r=>String(r.id)===String(current.id));
  check(ordinal>=0&&ordinal===slot,'qualification_slot_order');
  return {slot:slot+1,candidate_ids:candidates.map(r=>String(r.id))};
}

export function dailyCandidates({context,policy,current,history,now}) {
  check(iso(now),'clock_invalid');
  const time=Date.parse(now),start=Date.parse(policy.epoch.starts_at),end=Date.parse(policy.epoch.expires_at);
  check(time>=start&&time+policy.minimum_remaining_seconds*1000<=end,'daily_epoch_closed');
  check(first(context.run_attempt)&&first(current.run_attempt),'scheduled_rerun_refused');
  check(context.ref==='refs/heads/main'&&current.head_branch==='main','scheduled_ref_refused');
  const slot=policy.slots.findIndex(s=>s.cron===context.schedule);
  check(slot>=0,'daily_slot_refused');
  const selected=policy.slots[slot],slotStart=Date.parse(selected.at),slotEnd=slotStart+3600000;
  check(time>=slotStart&&time<slotEnd,'daily_admission_window_closed');
  check(iso(current.created_at)&&Date.parse(current.created_at)>=slotStart&&Date.parse(current.created_at)<slotEnd,'daily_event_outside_slot');
  const candidates=history.filter(r=>r.event==='schedule'&&r.head_branch==='main'&&Date.parse(r.created_at)>=start);
  check(candidates.length>0&&candidates.length<=14,'daily_candidate_budget');
  check(candidates.every(r=>iso(r.created_at)&&Date.parse(r.created_at)<=time&&Date.parse(r.created_at)<end&&first(r.run_attempt)&&sha(r.head_sha)),'daily_candidate_identity');
  const days=new Map();
  for(const r of candidates){
    const day=r.created_at.slice(0,10),expected=policy.slots.find(s=>s.at.slice(0,10)===day);
    check(expected&&Date.parse(r.created_at)>=Date.parse(expected.at)&&Date.parse(r.created_at)<Date.parse(expected.at)+3600000,'daily_candidate_outside_slot');
    const rows=days.get(day)??[];rows.push(r);days.set(day,rows);
    check(rows.length===1,'daily_candidate_already_exists');
  }
  const currentRow=candidates.find(r=>String(r.id)===String(current.id));
  check(currentRow&&currentRow.head_sha===current.head_sha&&currentRow.created_at===current.created_at,'daily_current_identity_mismatch');
  const missing=policy.slots.slice(0,slot).filter(s=>!days.has(s.at.slice(0,10))).map(s=>({expected_at:s.at,utc_day:s.at.slice(0,10),classification:'no_run_in_complete_history'}));
  return {slot:slot+1,candidate_ids:candidates.map(r=>String(r.id)),utc_day:selected.at.slice(0,10),expected_slot_at:selected.at,admission_window_ends_at:new Date(slotEnd).toISOString(),remaining_automatic_candidates:14-candidates.length,missing_prior_slots:missing};
}

export async function admission({policy,context,now,api,sourceCheck,readBaseline,readNow=()=>now}) {
  const result={schema_version:1,scope:'ci_execution_admission',allowed:false,outcome:'held',reason:'unclassified',observed_at:now,repository:REPOSITORY,workflow_path:WORKFLOW,github_run_id:String(context?.run_id??''),github_run_attempt:Number(context?.run_attempt),event:context?.event,head_sha:context?.sha,epoch_id:policy?.epoch?.id??null,hosted_execution_submitted:false};
  try {
    validatePolicy(policy);
    check(context.repository===REPOSITORY&&id(context.run_id)&&id(context.run_attempt)&&sha(context.sha),'github_context_invalid');
    check(['schedule','workflow_dispatch'].includes(context.event),'event_refused');
    const prefix=`/repos/${REPOSITORY}/actions`,current=await api(`${prefix}/runs/${context.run_id}`);
    check(String(current.id)===String(context.run_id)&&current.event===context.event&&current.head_sha===context.sha&&Number(current.run_attempt)===Number(context.run_attempt)&&id(current.workflow_id),'current_run_identity_mismatch');
    check(current.repository?.full_name===REPOSITORY&&current.head_branch===context.ref?.replace(/^refs\/heads\//,''),'current_run_target_mismatch');
    const workflow=await api(`${prefix}/workflows/${current.workflow_id}`);
    check(String(workflow.id)===String(current.workflow_id)&&workflow.path===WORKFLOW,'workflow_identity_mismatch');
    await sourceCheck(policy.reviewed_source_commit,context.sha);
    if(context.event==='workflow_dispatch'){
      check(policy.allowed_manual_refs.includes(context.ref),'manual_ref_refused');
      return {...result,allowed:true,outcome:'manual_admitted',reason:'explicit_manual_dispatch'};
    }
    check(['qualification','daily'].includes(policy.mode),'schedule_disabled');
    const daily=policy.mode==='daily';
    const baseline=await readBaseline(policy.baseline_evidence_file);validateBaseline(baseline,policy);
    const getJobs=run=>completePages(page=>api(`${prefix}/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100&page=${page}`),'jobs');
    const historicalManualRefs=new Set(policy.allowed_manual_refs);
    const observedBaselines=new Map();
    let historyStartedAt=policy.epoch.starts_at;
    for(const b of baseline.runs){
      const run=await api(`${prefix}/runs/${b.run_id}`);
      // Reviewed historical runs remain valid after their temporary branch is
      // removed from today's dispatch permission. Their exact IDs/source bind.
      check(run.event===(daily?'schedule':'workflow_dispatch')&&String(run.id)===String(b.run_id)&&run.workflow_id===current.workflow_id&&run.repository?.full_name===REPOSITORY,'baseline_github_identity');
      if(daily)check(run.head_branch==='main'&&iso(run.created_at)&&Date.parse(run.created_at)<Date.parse(policy.epoch.starts_at),'baseline_scheduled_run_invalid');
      validateHostedSuccess(run,await getJobs(run),{headSha:b.head_sha,runAttempt:b.run_attempt,requireManifestIdentity:daily});
      observedBaselines.set(String(run.id),run);
      if(daily&&Date.parse(run.created_at)<Date.parse(historyStartedAt))historyStartedAt=run.created_at;
      if(!daily)historicalManualRefs.add(`refs/heads/${run.head_branch}`);
    }
    result.history_started_at=historyStartedAt;
    const historyFilter=daily?'':`created=${encodeURIComponent('>='+historyStartedAt)}&`;
    const history=await completePages(page=>api(`${prefix}/workflows/${current.workflow_id}/runs?${historyFilter}per_page=100&page=${page}`),'workflow_runs');
    check(history.every(r=>id(r.id)&&r.workflow_id===current.workflow_id&&iso(r.created_at)&&(daily||Date.parse(r.created_at)>=Date.parse(historyStartedAt))),'history_run_identity');
    if(daily)for(const [runId,observed] of observedBaselines){
      const row=history.find(r=>String(r.id)===runId);
      check(row&&row.run_attempt===observed.run_attempt&&row.head_sha===observed.head_sha&&row.event===observed.event&&row.head_branch===observed.head_branch&&row.created_at===observed.created_at&&row.repository?.full_name===REPOSITORY&&row.status==='completed'&&row.conclusion==='success','baseline_history_mismatch');
    }
    const candidatesFor=daily?dailyCandidates:qualificationCandidates;
    const bound=candidatesFor({context,policy,current,history,now:readNow()});
    Object.assign(result,bound);
    if(daily)check(bound.missing_prior_slots.length===0,'daily_missing_prior_slot');
    const approvedBaselineIds=new Set(daily?baseline.runs.map(r=>String(r.run_id)):[]);
    const others=history.filter(r=>String(r.id)!==String(current.id)&&!approvedBaselineIds.has(String(r.id))&&(['schedule','workflow_dispatch'].includes(r.event))&&(r.event==='schedule'?r.head_branch==='main':historicalManualRefs.has(`refs/heads/${r.head_branch}`)));
    result.prior_eligible_run_ids=[];result.future_unstarted_run_ids=[];result.prior_observations=[];
    if(daily)result.excluded_prior_run_ids=[];
    for(const run of others){
      const observation=priorObservation(run);result.prior_observations.push(observation);
      let jobs;
      if(daily&&Date.parse(run.created_at)<Date.parse(historyStartedAt)){
        Object.assign(observation,{run_started_at:iso(run.run_started_at)?run.run_started_at:null,updated_at:iso(run.updated_at)?run.updated_at:null,classification:'older_history_timing_unknown'});
        let scope=olderDailyHistoryScope(run,undefined,historyStartedAt,readNow());
        if(scope==='inspect_jobs'){
          jobs=await getJobs(run);Object.assign(observation,priorObservation(run,jobs),{classification:'older_history_timing_unknown'});
          scope=olderDailyHistoryScope(run,jobs,historyStartedAt,readNow());
        }
        observation.history_scope=scope;
        if(scope==='outside_review_window'){
          observation.classification='completed_before_review_window';result.excluded_prior_run_ids.push(String(run.id));continue;
        }
      }
      jobs??=await getJobs(run);
      Object.assign(observation,priorObservation(run,jobs));
      if(futureUnstarted(run,jobs,current)){observation.classification='hosted_unstarted';result.future_unstarted_run_ids.push(String(run.id));continue;}
      result.prior_eligible_run_ids.push(String(run.id));
      validateHostedSuccess(run,jobs,{headSha:!daily&&run.event==='schedule'?current.head_sha:undefined,requireManifestIdentity:daily});
      observation.classification='hosted_steps_successful';
    }
    // API reads consume time too. Recheck the actual admission deadline and
    // source after the complete history has been examined under the CI lock.
    result.observed_at=readNow();candidatesFor({context,policy,current,history,now:result.observed_at});
    await sourceCheck(policy.reviewed_source_commit,context.sha);
    return {...result,allowed:true,outcome:daily?'daily_admitted':'qualification_admitted',reason:'bounded_slot_and_prior_success'};
  } catch(error) {
    const safe=typeof error?.message==='string'&&/^[a-z][a-z0-9_]{0,100}$/.test(error.message)?error.message:'github_or_setup_unavailable';
    return {...result,reason:safe};
  }
}

export function checkSource(repo,reviewedCommit,headSha) {
  check(execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim()===headSha,'checkout_identity_mismatch');
  execFileSync('git',['cat-file','-e',`${reviewedCommit}^{commit}`],{cwd:repo,stdio:'ignore'});
  const changed=execFileSync('git',['diff','--name-only',reviewedCommit,'HEAD','--',...PROTECTED_SOURCE_PATHS],{cwd:repo,encoding:'utf8'}).trim();
  check(changed==='','protected_source_changed');
  check(execFileSync('git',['status','--porcelain','--',...PROTECTED_SOURCE_PATHS],{cwd:repo,encoding:'utf8'}).trim()==='','protected_source_dirty');
}

async function main() {
  const env=process.env,repo=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
  let policy,context={repository:env.GITHUB_REPOSITORY,run_id:env.GITHUB_RUN_ID,run_attempt:env.GITHUB_RUN_ATTEMPT,event:env.GITHUB_EVENT_NAME,sha:env.GITHUB_SHA,ref:env.GITHUB_REF};
  let result;
  try{
    policy=JSON.parse(readFileSync(env.ACME_ADMISSION_POLICY_FILE,'utf8'));
    context.schedule=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8')).schedule;
    const api=async path=>{
      check(typeof env.GITHUB_TOKEN==='string'&&env.GITHUB_TOKEN.length>0,'github_auth_unavailable');
      const response=await fetch(`https://api.github.com${path}`,{headers:{Accept:'application/vnd.github+json',Authorization:`Bearer ${env.GITHUB_TOKEN}`,'X-GitHub-Api-Version':'2026-03-10'},signal:AbortSignal.timeout(15000)});
      check(response.ok,'github_api_unavailable');return response.json();
    };
    result=await admission({policy,context,now:new Date().toISOString(),readNow:()=>new Date().toISOString(),api,sourceCheck:(base,head)=>checkSource(repo,base,head),readBaseline:path=>JSON.parse(readFileSync(resolve(repo,path),'utf8'))});
  }catch{result={schema_version:1,scope:'ci_execution_admission',allowed:false,outcome:'held',reason:'policy_or_context_unavailable',hosted_execution_submitted:false};}
  check(typeof env.ACME_ADMISSION_OUT==='string'&&env.ACME_ADMISSION_OUT.length>0,'admission_output_required');
  const out=resolve(env.ACME_ADMISSION_OUT);mkdirSync(dirname(out),{recursive:true,mode:0o700});writeFileSync(out,JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'});
  if(env.GITHUB_OUTPUT)appendFileSync(env.GITHUB_OUTPUT,`allowed=${result.allowed}\nadmission_outcome=${result.outcome}\n`);
  console.log(JSON.stringify({allowed:result.allowed,outcome:result.outcome,reason:result.reason}));
  process.exitCode=result.allowed?0:2;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error('Admission failed before a safe artifact could be retained.');process.exitCode=2;});
