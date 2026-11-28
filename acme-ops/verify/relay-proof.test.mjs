import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs, {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {syncBuiltinESMExports} from 'node:module';
import * as nodeModule from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {appEnvironment, createAttemptDirectory, createMcpClient, runProof, sanitize, stopChild, validateHandoff, validateResult, validateStored} from './relay-proof.mjs';

// These synthetic records exercise the public runner's result consumer only.
// They do not execute or qualify an application business contract.
const expected = {sessionId:'vs_fixture',runId:'vr_fixture',sandboxId:'fixture-sandbox',appVersion:'fixture-app@1',checkIds:['first','second']};
function result() {
  return {status:'completed',suite:'application_workflow_v1',scope:'application_workflow_v1',session_id:expected.sessionId,run_id:expected.runId,
    manifest:{run_id:expected.runId,app:{app_version:expected.appVersion}},complete:true,app_verified:true,verdict:'verified',
    checks:expected.checkIds.map(id=>({id,status:'held'}))};
}
function snapshot(r=result()) {
  return {sandbox_id:expected.sandboxId,flow_run_id:expected.runId,workflow_result:{receipt_verification:{
    scope:r.scope,app_version:{value:expected.appVersion,source:'declared'},complete:r.complete,app_verified:r.app_verified,verdict:r.verdict,checks:structuredClone(r.checks),
  }}};
}
function temporary(t) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'acme-runner-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const childEnv=()=>({PATH:dirname(process.execPath),NO_COLOR:'1'});
function mcp(t,body,{timeoutMs=1000,signal}={}) {
  const source=`const readline=require('node:readline');
    const reply=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');
    readline.createInterface({input:process.stdin}).on('line',line=>{const request=JSON.parse(line);if(request.id===undefined)return;${body}});`;
  const client=createMcpClient({command:process.execPath,args:['-e',source],env:childEnv(),timeoutMs,signal});
  t.after(async()=>{assert.equal(await stopChild(client.child,250),true);});
  return client;
}

test('importing runner has no execution entry-point side effects',async t=>{
  const cwd=temporary(t), moduleURL=new URL('./relay-proof.mjs',import.meta.url).href;
  const child=spawn(process.execPath,['--input-type=module','-e',`await import(${JSON.stringify(moduleURL)});console.log('import-only');`],{cwd,env:childEnv(),stdio:['ignore','pipe','pipe']});
  t.after(()=>stopChild(child,250));
  let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
  const [code]=await once(child,'exit');
  assert.equal(code,0,stderr);assert.equal(stdout.trim(),'import-only');assert.deepEqual(fs.readdirSync(cwd),[]);
});

test('runtime child receives explicit file/twin bindings and no ambient account or control settings',async t=>{
  const dir=temporary(t);
  const prohibited=['SECRET_ARN','DYNAMODB_TABLE','AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY','AWS_PROFILE','AWS_WEB_IDENTITY_TOKEN_FILE','NODE_OPTIONS','NODE_PATH','STRIPE_API_KEY','STRIPE_BASE_URL','FETCHSANDBOX_API_KEY','ANTHROPIC_API_KEY','TICK_INTERVAL','TICK_INTERVAL_MS','LOOPLABS_CONTROL_SECRET','APPROVER_USER_IDS'];
  const inherited={PATH:dirname(process.execPath),LANG:'C',...Object.fromEntries(prohibited.map(k=>[k,'fixture-sentinel']))};
  const env=appEnvironment({inherited,workflow:'fixture',port:8181,stateFile:join(dir,'state.json'),home:dir,flowRunId:'vr_fixture',legs:{stripe:{sandbox_id:'stripe-fixture',base_url:'https://fetchsandbox.com/sandbox/stripe-fixture',api_key:'synthetic-twin-key'}}});
  const source=`const forbidden=${JSON.stringify(prohibited.filter(k=>!['STRIPE_API_KEY','STRIPE_BASE_URL'].includes(k)))};
    process.stdout.write(JSON.stringify({forbidden:forbidden.filter(k=>k in process.env),workflow:process.env.WORKFLOW,port:process.env.PORT,host:process.env.HOST,state:process.env.STATE_FILE,flow:process.env.X_FLOW_RUN_ID,stripeURL:process.env.STRIPE_BASE_URL,twinKeyMatches:process.env.STRIPE_API_KEY==='synthetic-twin-key'}));`;
  const child=spawn(process.execPath,['-e',source],{env,stdio:['ignore','pipe','pipe']});t.after(()=>stopChild(child,250));
  let output='';child.stdout.on('data',b=>output+=b);const [code]=await once(child,'exit');assert.equal(code,0);
  assert.deepEqual(JSON.parse(output),{forbidden:[],workflow:'fixture',port:'8181',host:'127.0.0.1',state:join(dir,'state.json'),flow:'vr_fixture',stripeURL:'https://fetchsandbox.com/sandbox/stripe-fixture',twinKeyMatches:true});
});

for(const key of ['SECRET_ARN','DYNAMODB_TABLE','AWS_PROFILE','NODE_OPTIONS','NODE_PATH','TICK_INTERVAL_MS','STATE_FILE','HOME']) {
  test(`contract environment cannot override ${key}`,()=>{
    assert.throws(()=>appEnvironment({inherited:{},workflow:'fixture',port:8181,stateFile:'/fixture/state',appEnv:{[key]:'fixture-sentinel'}}),/unsafe_contract_environment/);
  });
}
for(const base_url of ['https://api.stripe.com/sandbox/fixture','http://fetchsandbox.com/sandbox/fixture','https://fetchsandbox.com/sandbox/another','https://fetchsandbox.com/sandbox/fixture?query=1','https://fetchsandbox.com/sandbox/fixture#fragment','https://user:pass@fetchsandbox.com/sandbox/fixture']) {
  test(`rejects provider binding ${base_url}`,()=>{
    assert.throws(()=>appEnvironment({inherited:{},workflow:'fixture',port:8181,stateFile:'/fixture/state',legs:{stripe:{sandbox_id:'fixture',base_url,api_key:'synthetic'}}}),/unsafe_provider_binding/);
  });
}
test('rejects absent twin key and unknown provider mapping',()=>{
  const args={inherited:{},workflow:'fixture',port:8181,stateFile:'/fixture/state'};
  assert.throws(()=>appEnvironment({...args,legs:{stripe:{sandbox_id:'fixture',base_url:'https://fetchsandbox.com/sandbox/fixture'}}}),/missing_twin_credential/);
  assert.throws(()=>appEnvironment({...args,legs:{unknown:{}}}),/unsupported_provider_binding/);
});

test('synthetic valid result permits reordering without changing exact inventory',()=>{
  const r=result();r.checks.reverse();assert.equal(validateResult(r,expected).passed,true);
});
const invalidResults={
  'empty checks':r=>r.checks=[],
  'missing check':r=>r.checks.pop(),
  'duplicate check with unchanged count':r=>r.checks[1]={...r.checks[0]},
  'wrong check with unchanged count':r=>r.checks[1].id='unexpected',
  'boolean status':r=>r.checks[0].status=true,
  'string complete':r=>r.complete='true',
  'string app_verified':r=>r.app_verified='true',
  'wrong session':r=>r.session_id='vs_other',
  'wrong run':r=>r.run_id='vr_other',
  'wrong manifest run':r=>r.manifest.run_id='vr_other',
  'wrong application version':r=>r.manifest.app.app_version='old-app',
  'missing manifest':r=>delete r.manifest,
  'wrong suite':r=>r.suite='provider-reference',
  'wrong scope':r=>r.scope='provider-reference',
  'running with stale verified fields':r=>r.status='running',
  'queued with stale verified fields':r=>r.status='queued',
  'error with stale verified fields':r=>r.status='error',
  'expired with stale verified fields':r=>r.status='expired',
  'cancelled with stale verified fields':r=>r.status='cancelled',
  'violated check contradicting verified':r=>r.checks[0].status='violated',
  'unmeasured check contradicting verified':r=>r.checks[0].status='unmeasured',
};
for(const [label,mutate] of Object.entries(invalidResults)) test(`rejects synthetic result: ${label}`,()=>{const r=result();mutate(r);assert.throws(()=>validateResult(r,expected));});
test('rejects empty or duplicate expected inventory',()=>{
  assert.throws(()=>validateResult(result(),{...expected,checkIds:[]}));
  assert.throws(()=>validateResult(result(),{...expected,checkIds:['first','first']}));
});
test('retains failed and unmeasured outcomes without converting them to passes',()=>{
  const failed=result();Object.assign(failed,{verdict:'failing',app_verified:false});failed.checks[0].status='violated';assert.equal(validateResult(failed,expected).passed,false);
  const unknown=result();Object.assign(unknown,{verdict:'inconclusive',app_verified:false,complete:false});unknown.checks[0].status='unmeasured';assert.equal(validateResult(unknown,expected).passed,false);
});
test('frozen contract binds assertion content, not only identical check IDs',()=>{
  const contractChecks=expected.checkIds.map(id=>({id,assertion:{select:'records[*]',count:1,required:true}}));
  const r=result();r.manifest.checks=structuredClone(contractChecks);
  assert.equal(validateResult(r,{...expected,contractChecks}).passed,true);
  r.manifest.checks[0].assertion.count=0;
  assert.throws(()=>validateResult(r,{...expected,contractChecks}),/stored_contract_mismatch/);
});

test('stored synthetic receipt matches the same result even with reordered rows',()=>{
  const r=result(),s=snapshot(r);s.workflow_result.receipt_verification.checks.reverse();assert.equal(validateStored(s,r,expected).passed,true);
});
const invalidStored={
  'wrong sandbox':s=>s.sandbox_id='other',
  'wrong flow':s=>s.flow_run_id='vr_old',
  'missing receipt':s=>delete s.workflow_result.receipt_verification,
  'wrong scope':s=>s.workflow_result.receipt_verification.scope='other',
  'wrong version':s=>s.workflow_result.receipt_verification.app_version.value='old',
  'wrong version provenance':s=>s.workflow_result.receipt_verification.app_version.source='guessed',
  'missing checks':s=>delete s.workflow_result.receipt_verification.checks,
  'empty checks':s=>s.workflow_result.receipt_verification.checks=[],
  'duplicate checks':s=>s.workflow_result.receipt_verification.checks[1]={id:'first',status:'held'},
  'string boolean':s=>s.workflow_result.receipt_verification.complete='true',
  'different stored outcome':s=>{const v=s.workflow_result.receipt_verification;v.verdict='failing';v.app_verified=false;v.checks[0].status='violated';},
};
for(const [label,mutate] of Object.entries(invalidStored)) test(`rejects stored synthetic receipt: ${label}`,()=>{const s=snapshot();mutate(s);assert.throws(()=>validateStored(s,result(),expected));});
test('missing or malformed snapshot cannot pass',()=>{
  for(const s of [null,{},[],{sandbox_id:expected.sandboxId,flow_run_id:expected.runId,workflow_result:null}])assert.throws(()=>validateStored(s,result(),expected));
});

function handoff(t) {
  const home=temporary(t),dir=join(home,'.fetchsandbox','handoffs','run-fixture');mkdirSync(dir,{recursive:true,mode:0o700});chmodSync(dir,0o700);
  const file=join(dir,'test.env');writeFileSync(file,'SYNTHETIC_ONLY=not-a-real-credential\n',{mode:0o600});chmodSync(file,0o600);
  const opts={home,sessionId:expected.sessionId,runId:expected.runId,variableNames:['FETCHSANDBOX_VERIFIER_TOKEN','STRIPE_API_KEY']};
  const creds={credentials_installed:true,session_id:expected.sessionId,run_id:expected.runId,variable_names:[...opts.variableNames],credential_file:file};
  return {home,dir,file,opts,creds};
}
test('valid handoff uses metadata without reading protected dotenv content',t=>{
  const f=handoff(t),original=fs.readFileSync;let reads=0;
  fs.readFileSync=function(path,...args){if(String(path)===f.file){reads++;throw Error('Protected handoff was read');}return original.call(this,path,...args);};syncBuiltinESMExports();
  try{assert.equal(validateHandoff(f.creds,f.opts),f.file);assert.equal(reads,0);}finally{fs.readFileSync=original;syncBuiltinESMExports();}
});
for(const [label,change] of Object.entries({
  'wrong session':f=>f.creds.session_id='other',
  'wrong run':f=>f.creds.run_id='other',
  'string installation flag':f=>f.creds.credentials_installed='true',
  'missing variable':f=>f.creds.variable_names.pop(),
  'duplicate variable':f=>f.creds.variable_names[1]=f.creds.variable_names[0],
  'foreign file':f=>f.creds.credential_file=join(f.home,'outside.env'),
  'insecure file mode':f=>chmodSync(f.file,0o644),
  'insecure directory mode':f=>chmodSync(f.dir,0o755),
  'missing file':f=>rmSync(f.file),
})) test(`rejects handoff: ${label}`,t=>{const f=handoff(t);change(f);assert.throws(()=>validateHandoff(f.creds,f.opts));});
test('rejects a symlinked handoff file without following it',t=>{
  const f=handoff(t),outside=join(f.home,'outside.env');writeFileSync(outside,'fixture',{mode:0o600});rmSync(f.file);symlinkSync(outside,f.file);assert.throws(()=>validateHandoff(f.creds,f.opts),/handoff_symlink/);
});
test('rejects a symlinked handoff ancestor',t=>{
  const f=handoff(t),real=join(f.home,'real-run');fs.renameSync(f.dir,real);symlinkSync(real,f.dir);assert.throws(()=>validateHandoff(f.creds,f.opts),/handoff_symlink/);
});

test('attempt directories refuse collisions and preserve earlier evidence',t=>{
  const root=temporary(t),path=join(root,'attempt'),created=createAttemptDirectory(path);assert.equal(created,path);
  assert.equal(statSync(path).mode&0o777,0o700);const marker=join(path,'outcome.json');writeFileSync(marker,'earlier-failed-attempt');
  assert.throws(()=>createAttemptDirectory(path),{code:'EEXIST'});assert.equal(readFileSync(marker,'utf8'),'earlier-failed-attempt');
});
test('default attempt directories are distinct',t=>{
  const a=createAttemptDirectory(),b=createAttemptDirectory();t.after(()=>{rmSync(a,{recursive:true,force:true});rmSync(b,{recursive:true,force:true});});assert.notEqual(a,b);assert.equal(statSync(a).mode&0o777,0o700);
});

test('real MCP child initialization, notifications, concurrent IDs and tool JSON round trip',async t=>{
  const c=mcp(t,`if(request.method==='initialize')reply(request.id,{serverInfo:{name:'fixture',version:'0.0.0'}});
    else if(request.method==='tools/list')reply(request.id,{tools:[{name:'fixture_echo'}]});
    else if(request.method==='tools/call')setTimeout(()=>reply(request.id,{content:[{type:'text',text:JSON.stringify(request.params.arguments)}]}),request.params.arguments.delay);`);
  assert.deepEqual(await c.init(),{name:'fixture',version:'0.0.0'});assert.deepEqual(await c.listTools(),{tools:[{name:'fixture_echo'}]});
  const [slow,fast]=await Promise.all([c.call('fixture_echo',{value:'slow',delay:30}),c.call('fixture_echo',{value:'fast',delay:1})]);assert.equal(slow.value,'slow');assert.equal(fast.value,'fast');
});
test('real MCP child exit rejects pending call and future requests',async t=>{
  const c=mcp(t,'process.exit(7);');await assert.rejects(c.init(),/mcp_exited|mcp_write_failed/);await assert.rejects(c.listTools(),/mcp_closed/);
});
test('real MCP child silence times out a pending call',async t=>{
  const c=mcp(t,'/* Deliberately do not answer the request. */',{timeoutMs:120});const began=performance.now();await assert.rejects(c.init(),/mcp_response_timeout/);assert.ok(performance.now()-began<2000);
});
test('MCP cancellation rejects pending requests promptly while allowing cleanup calls',async t=>{
  const controller=new AbortController();
  const c=mcp(t,`if(request.method==='tools/call')reply(request.id,{content:[{type:'text',text:'{"closed":true}'}]});`,{timeoutMs:10000,signal:controller.signal});
  const began=performance.now(),rejected=assert.rejects(c.init(),/mcp_aborted/);
  controller.abort();await rejected;assert.ok(performance.now()-began<1000);
  assert.deepEqual(await c.call('fixture_cleanup',{},500),{closed:true});
});
test('malformed MCP line cannot satisfy a pending request',async t=>{
  const c=mcp(t,`process.stdout.write('not-json\\n');`,{timeoutMs:120});await assert.rejects(c.init(),/mcp_response_timeout/);
});
test('non-object MCP JSON is ignored without crashing the consumer',async t=>{
  const c=mcp(t,`process.stdout.write('null\\n[]\\n42\\n');reply(request.id,{serverInfo:{name:'fixture',version:'0.0.0'}});`);
  assert.deepEqual(await c.init(),{name:'fixture',version:'0.0.0'});
});
test('MCP RPC error is bounded and does not leak remote error data',async t=>{
  const c=mcp(t,`process.stdout.write(JSON.stringify({id:request.id,error:{message:'fixture-private-value'}})+'\\n');`);await assert.rejects(c.init(),e=>e.message==='mcp_rpc_error');
});
test('MCP tool isError remains a failure even with success-looking JSON',async t=>{
  const c=mcp(t,`reply(request.id,{isError:true,content:[{type:'text',text:'{"passed":true}'}]});`);await assert.rejects(c.call('fixture',{}),/mcp_tool_error/);
});
test('malformed MCP tool JSON cannot be treated as a result',async t=>{
  const c=mcp(t,`reply(request.id,{content:[{type:'text',text:'not-json'}]});`);await assert.rejects(c.call('fixture',{}),/mcp_invalid_tool_json/);
});
test('missing MCP executable rejects initialization',async t=>{
  const c=createMcpClient({command:join(temporary(t),'does-not-exist'),env:childEnv(),timeoutMs:500});t.after(()=>stopChild(c.child,250));await assert.rejects(c.init(),/mcp_spawn_failed|mcp_write_failed|mcp_exited/);
});
test('stopChild confirms forced termination when owned child ignores SIGTERM',async t=>{
  const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000);"],{env:childEnv(),stdio:['ignore','pipe','pipe']});
  t.after(()=>stopChild(child,250));await once(child.stdout,'data');assert.equal(await stopChild(child,40),true);assert.equal(child.signalCode,'SIGKILL');
});
test('stopChild treats absent and already exited children as stopped',async()=>{
  assert.equal(await stopChild(undefined),true);const child=spawn(process.execPath,['-e','process.exit(0)'],{env:childEnv(),stdio:'ignore'});await once(child,'exit');assert.equal(await stopChild(child,40),true);
});
test('stopChild removes an owned descendant after its process-group leader exits',{skip:process.platform==='win32'},async t=>{
  const descendantSource="process.on('SIGTERM',()=>{});process.send('ready');setInterval(()=>{},1000);";
  const leaderSource=`const {spawn}=require('node:child_process');
    const descendant=spawn(process.execPath,['-e',${JSON.stringify(descendantSource)}],{env:{PATH:${JSON.stringify(dirname(process.execPath))}},stdio:['ignore','ignore','ignore','ipc']});
    descendant.once('message',()=>{console.log(JSON.stringify({descendant:descendant.pid}));descendant.disconnect();descendant.unref();process.exit(0);});`;
  const leader=spawn(process.execPath,['-e',leaderSource],{env:childEnv(),detached:true,stdio:['ignore','pipe','pipe']});leader.proofGroup=true;
  let descendant;
  t.after(async()=>{
    if(descendant){try{process.kill(descendant,'SIGKILL');}catch(e){if(e.code!=='ESRCH')throw e;}}
    await stopChild(leader,250);
  });
  const exited=once(leader,'exit');const [chunk]=await once(leader.stdout,'data');descendant=JSON.parse(chunk.toString()).descendant;
  const [code]=await exited;assert.equal(code,0);assert.equal(leader.exitCode,0);
  assert.equal(process.kill(descendant,0),true,'Fixture descendant must outlive its leader');
  assert.equal(await stopChild(leader,500),true);
  assert.throws(()=>process.kill(descendant,0),{code:'ESRCH'});
  t.diagnostic(JSON.stringify({owned_group_leader:leader.pid,owned_descendant:descendant,descendant_after_stop:'ESRCH'}));
});
test('sanitized artifacts redact opaque secrets and nested credential fields',()=>{
  const value={text:'prefix opaque-fixture-secret suffix Bearer hidden-value',nested:{authorization:'token',STRIPE_API_KEY:'key',access_token:'access'},arr:['opaque-fixture-secret'],count:2};
  const clean=sanitize(value,['opaque-fixture-secret']);assert.deepEqual(clean,{text:'prefix [REDACTED] suffix Bearer [REDACTED]',nested:{authorization:'[REDACTED]',STRIPE_API_KEY:'[REDACTED]',access_token:'[REDACTED]'},arr:['[REDACTED]'],count:2});assert.equal(value.count,2);
});

// Producer-path controls stop before business execution. The fixture bundle is
// only a local process/listener witness; it does not emulate the business app or
// return a fabricated passing application result.
async function availablePort() {
  const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;
}
function processBundle(dir,{exitImmediately=false,providers=[]}={}) {
  const path=join(dir,'fixture-bundle.mjs');
  writeFileSync(path,exitImmediately?'process.exit(7);':`
    import {createServer} from 'node:http';
    const port=Number(process.env.PORT);
    createServer((req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end('{"fixture":true}');}).listen(port,'127.0.0.1',()=>{
      console.log(JSON.stringify({msg:'listening',port,workflow:process.env.WORKFLOW,store:'FileStore',verifier:false,providers:${JSON.stringify(providers)}.filter(name=>process.env[name.toUpperCase()+'_BASE_URL'])}));
    });
  `);
  return path;
}
async function controlledProof(t,{bundle,port,out,extra={},interruptAfterPing=false,absentTunnelStatusURL,ownedSandbox}) {
  const originalFetch=globalThis.fetch,oldNow=process.env.PROOF_NOW,calls=[],requests=[];
  let interruptTimer;
  globalThis.fetch=async(input,opts)=>{
    const url=new URL(String(input));calls.push(url.href);requests.push({url:url.href,method:opts?.method??'GET'});
    if(url.href==='https://fetchsandbox.com/api/build')return new Response(JSON.stringify({commit:'synthetic-build-only',env:'fixture'}),{status:200});
    if(absentTunnelStatusURL&&url.href===absentTunnelStatusURL&&(!opts?.method||opts.method==='GET'))return new Response('{}',{status:404});
    if(ownedSandbox&&url.href===`https://fetchsandbox.com/api/sandboxes/${ownedSandbox.id}`&&(!opts?.method||opts.method==='GET'))return new Response(JSON.stringify(ownedSandbox),{status:200});
    if(url.origin===`http://127.0.0.1:${port}`&&url.pathname==='/ping') {
      const response=await originalFetch(input,opts);
      if(interruptAfterPing)interruptTimer=setTimeout(()=>process.emit('SIGTERM'),50);
      return response;
    }
    throw Error('Unexpected network request in local producer control');
  };
  const beforeSignals={SIGINT:process.listenerCount('SIGINT'),SIGTERM:process.listenerCount('SIGTERM')};
  let code;
  try {
    code=await runProof('duplicate-charge-remediation',{
      PATH:`${dirname(process.execPath)}:/usr/bin:/bin`,PROOF_OUT_DIR:out,PROOF_PORT:String(port),PROOF_TIMEOUT_SECONDS:'30',
      PROOF_BUNDLE:bundle,FETCHSANDBOX_API_KEY:'synthetic-control-key-not-an-account',...extra,
    });
  } finally {
    clearTimeout(interruptTimer);
    globalThis.fetch=originalFetch;
    if(oldNow===undefined)delete process.env.PROOF_NOW;else process.env.PROOF_NOW=oldNow;
  }
  assert.equal(process.listenerCount('SIGINT'),beforeSignals.SIGINT);
  assert.equal(process.listenerCount('SIGTERM'),beforeSignals.SIGTERM);
  const outcome=JSON.parse(readFileSync(join(out,'outcome.json'),'utf8'));
  assert.equal(code,2);assert.equal(outcome.exit_code,2);assert.equal(outcome.failure.execution_submitted,false);
  assert.equal(outcome.outcome,'setup_or_execution_uncertain');assert.equal(existsSync(join(out,'receipt.json')),false);
  assert.equal(existsSync(join(tmpdir(),`acme-proof-port-${port}.lock`)),false);
  assert.equal(JSON.stringify(outcome).includes('synthetic-control-key-not-an-account'),false);
  return {outcome,calls,requests};
}

// This exact-import hook supplies transport metadata only. Empty checks and no
// seed are deliberate: these controls never execute or judge a business case.
function protocolContractHook() {
  const runnerURL=new URL('./relay-proof.mjs',import.meta.url).href;
  const contractURL=new URL('./contracts/duplicate-charge-remediation.mjs',import.meta.url);
  const protocol={providers:['stripe'],context:{goal:'Local producer protocol control only'},checks:[],coverage:{}};
  const fixtureURL=`data:text/javascript,${encodeURIComponent('export default '+JSON.stringify(protocol))}`;
  let intercepted=0;
  const hook=nodeModule.registerHooks({resolve(specifier,context,nextResolve){
    if(context.parentURL===runnerURL){
      const requested=new URL(specifier,context.parentURL);
      if(requested.protocol===contractURL.protocol&&requested.pathname===contractURL.pathname&&/^\?attempt=[a-f0-9-]{36}$/.test(requested.search)&&!requested.hash){
        intercepted++;return {url:fixtureURL,shortCircuit:true};
      }
    }
    return nextResolve(specifier,context);
  }});
  return {deregister:()=>hook.deregister(),intercepted:()=>intercepted};
}
function retainControl(control,outcome) {
  const dir=process.env.ACME_CONTROL_EVIDENCE_DIR;if(!dir)return;
  assert.ok(['missing-auth','global-deadline','lost-plan','lost-configure','wrong-cleanup-run'].includes(control));
  mkdirSync(dir,{recursive:true,mode:0o700});
  const digest=url=>createHash('sha256').update(readFileSync(url)).digest('hex');
  const evidence={schema_version:1,scope:'local_producer_control',control,synthetic_inputs:true,business_execution:false,assertions_held:true,
    recorded_at:new Date().toISOString(),runtime:{node:process.version,platform:process.platform,arch:process.arch},
    source_sha256:{runner:digest(new URL('./relay-proof.mjs',import.meta.url)),tests:digest(new URL(import.meta.url))},
    outcome:sanitize(outcome,['synthetic-control-key-not-an-account','synthetic-twin-only'])};
  writeFileSync(join(dir,`local-control-${control}.json`),JSON.stringify(evidence,null,2)+'\n',{mode:0o600,flag:'wx'});
}
test('runProof missing bundle writes failure outcome and releases its locks',async t=>{
  const dir=temporary(t),port=await availablePort(),out=join(dir,'attempt');
  const {outcome,calls}=await controlledProof(t,{bundle:join(dir,'missing.mjs'),port,out});
  assert.equal(outcome.failure.code,'bundle_missing');assert.deepEqual(calls,[]);
  assert.equal(outcome.cleanup.local_and_relay_ok,true);
  assert.equal(existsSync(join(tmpdir(),'acme-proof-workflow-duplicate-charge-remediation.lock')),false);
});
test('runProof missing authentication records unavailable setup before any network request',async t=>{
  const dir=temporary(t),port=await availablePort();
  const {outcome,calls}=await controlledProof(t,{bundle:processBundle(dir),port,out:join(dir,'attempt'),extra:{FETCHSANDBOX_API_KEY:''}});
  assert.equal(outcome.failure.code,'authentication_missing');assert.deepEqual(calls,[]);
  assert.equal(outcome.cleanup.all_owned_resources_ok,true);assert.equal(outcome.application_verdict,null);
  retainControl('missing-auth',outcome);
});
test('runProof refuses occupied port and does not stop the foreign listener',async t=>{
  const dir=temporary(t),server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));const port=server.address().port;
  const {outcome,calls}=await controlledProof(t,{bundle:processBundle(dir),port,out:join(dir,'attempt')});
  assert.match(outcome.failure.code,/EADDRINUSE|address already in use/);assert.equal(server.listening,true);
  assert.deepEqual(calls,['https://fetchsandbox.com/api/build']);assert.equal(outcome.cleanup.application_stopped,true);
});
test('runProof startup failure retains nonpass and confirms local child cleanup',async t=>{
  const dir=temporary(t),port=await availablePort();
  const {outcome,calls}=await controlledProof(t,{bundle:processBundle(dir,{exitImmediately:true}),port,out:join(dir,'attempt')});
  assert.match(outcome.failure.code,/exited before listening/);assert.equal(outcome.cleanup.application_stopped,true);
  assert.equal(outcome.cleanup.mcp_stopped,true);assert.deepEqual(calls,['https://fetchsandbox.com/api/build']);
});
test('runProof MCP startup failure stops the app it already launched',async t=>{
  const dir=temporary(t),port=await availablePort(),out=join(dir,'attempt');
  const {outcome,calls}=await controlledProof(t,{bundle:processBundle(dir),port,out,extra:{FETCHSANDBOX_MCP_BIN:join(dir,'missing-mcp.mjs')}});
  assert.match(outcome.failure.code,/mcp_exited|mcp_write_failed/);assert.equal(outcome.cleanup.local_and_relay_ok,true);
  const runtime=JSON.parse(readFileSync(join(out,'runtime.json'),'utf8'));
  assert.throws(()=>process.kill(runtime.pid,0),{code:'ESRCH'});
  t.diagnostic(JSON.stringify({owned_application_pid:runtime.pid,application_after_stop:'ESRCH'}));
  assert.deepEqual(calls,['https://fetchsandbox.com/api/build',`http://127.0.0.1:${port}/ping`]);
});
test('runProof interruption cancels pending MCP initialization and records cleanup',async t=>{
  const dir=temporary(t),port=await availablePort(),out=join(dir,'attempt'),fixture=join(dir,'silent-mcp.mjs');
  writeFileSync(fixture,"process.stdin.resume();process.stdin.on('data',()=>{});");
  const began=performance.now();
  const {outcome}=await controlledProof(t,{bundle:processBundle(dir),port,out,extra:{FETCHSANDBOX_MCP_BIN:fixture},interruptAfterPing:true});
  assert.ok(performance.now()-began<5000,'Interruption must not wait for the normal 60-second MCP response deadline');
  assert.equal(outcome.failure.code,'proof_interrupted_or_deadline');
  assert.equal(outcome.cleanup.application_stopped,true,JSON.stringify(outcome.cleanup));assert.equal(outcome.cleanup.mcp_stopped,true,JSON.stringify(outcome.cleanup));
});
test('runProof actual global deadline cancels silent MCP initialization and records cleanup',{timeout:45000},async t=>{
  const dir=temporary(t),port=await availablePort(),out=join(dir,'attempt'),fixture=join(dir,'deadline-mcp.mjs');
  writeFileSync(fixture,"process.stdin.resume();process.stdin.on('data',()=>{});");
  const began=performance.now();
  const {outcome,calls}=await controlledProof(t,{bundle:processBundle(dir),port,out,extra:{FETCHSANDBOX_MCP_BIN:fixture}});
  const elapsed=performance.now()-began;
  assert.ok(elapsed>=29000&&elapsed<40000,`Actual 30-second deadline must fire without waiting for the 60-second MCP response timeout; observed ${elapsed}ms`);
  assert.equal(outcome.failure.code,'proof_interrupted_or_deadline');assert.equal(outcome.application_verdict,null);
  assert.equal(outcome.cleanup.application_stopped,true);assert.equal(outcome.cleanup.mcp_stopped,true);assert.equal(outcome.cleanup.all_owned_resources_ok,true);
  assert.deepEqual(calls,['https://fetchsandbox.com/api/build',`http://127.0.0.1:${port}/ping`]);
  retainControl('global-deadline',outcome);
});
test('runProof retains unknown tunnel cleanup after an open response is lost',async t=>{
  const dir=temporary(t),port=await availablePort(),out=join(dir,'attempt'),fixture=join(dir,'lost-open-mcp.mjs'),countFile=join(dir,'open-count.txt');
  writeFileSync(fixture,`
    import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';
    const tools=['manage_tunnel','validate_integration','plan_rehearsal','install_test_credentials','get_job','run_rehearsal','get_rehearsal','stop_rehearsal'];
    const send=(id,result)=>console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    createInterface({input:process.stdin}).on('line',line=>{
      const r=JSON.parse(line);if(r.id===undefined)return;
      if(r.method==='initialize')send(r.id,{serverInfo:{name:'local-protocol-fixture',version:'0.7.34'}});
      else if(r.method==='tools/list')send(r.id,{tools:tools.map(name=>({name}))});
      else if(r.params?.name==='manage_tunnel'&&r.params.arguments.action==='open'){
        appendFileSync(${JSON.stringify(countFile)},'open\\n');process.exit(9);
      }
    });
  `);
  const {outcome,calls}=await controlledProof(t,{bundle:processBundle(dir),port,out,extra:{FETCHSANDBOX_MCP_BIN:fixture}});
  assert.equal(readFileSync(countFile,'utf8'),'open\n');assert.equal(outcome.cleanup.tunnel_absent,false);
  assert.equal(outcome.cleanup.local_and_relay_ok,false);assert.equal(outcome.cleanup.application_stopped,true);
  assert.deepEqual(calls,['https://fetchsandbox.com/api/build',`http://127.0.0.1:${port}/ping`]);
});
test('runProof submits plan once and retains unknown provider cleanup after its response is lost',async t=>{
  const dir=temporary(t),port=await availablePort(),out=join(dir,'attempt'),fixture=join(dir,'lost-plan-mcp.mjs'),callsFile=join(dir,'tool-calls.jsonl');
  const tunnelId='a'.repeat(48),statusURL=`https://fetchsandbox.com/api/mcp/tunnels/${tunnelId}/status`;
  writeFileSync(fixture,`
    import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';
    const tools=['manage_tunnel','validate_integration','plan_rehearsal','install_test_credentials','get_job','run_rehearsal','get_rehearsal','stop_rehearsal'];
    const send=(id,result)=>console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    const tool=(id,value)=>send(id,{content:[{type:'text',text:JSON.stringify(value)}]});
    createInterface({input:process.stdin}).on('line',line=>{
      const r=JSON.parse(line);if(r.id===undefined)return;
      if(r.method==='initialize')send(r.id,{serverInfo:{name:'local-protocol-fixture',version:'0.7.34'}});
      else if(r.method==='tools/list')send(r.id,{tools:tools.map(name=>({name}))});
      else if(r.method==='tools/call'){
        appendFileSync(${JSON.stringify(callsFile)},JSON.stringify({name:r.params.name,action:r.params.arguments.action})+'\\n');
        if(r.params.name==='manage_tunnel'&&r.params.arguments.action==='open')tool(r.id,{tunnel_id:${JSON.stringify(tunnelId)},app_base_url:'https://fetchsandbox.com/relay/local-protocol-fixture'});
        else if(r.params.name==='plan_rehearsal')process.exit(9);
        else process.exit(10);
      }
    });
  `);
  const {outcome,calls}=await controlledProof(t,{bundle:processBundle(dir),port,out,extra:{FETCHSANDBOX_MCP_BIN:fixture},absentTunnelStatusURL:statusURL});
  const requests=readFileSync(callsFile,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(requests,[{name:'manage_tunnel',action:'open'},{name:'plan_rehearsal'}]);
  assert.match(outcome.failure.code,/mcp_exited|mcp_write_failed/);
  assert.equal(outcome.cleanup.tunnel_absent,true);assert.equal(outcome.cleanup.application_stopped,true);assert.equal(outcome.cleanup.mcp_stopped,true);
  assert.equal(outcome.cleanup.provider_resources_absent,false);assert.equal(outcome.cleanup.all_owned_resources_ok,false);
  assert.equal(existsSync(join(out,'execute.json')),false);assert.equal(existsSync(join(out,'receipt.json')),false);
  assert.deepEqual(calls,['https://fetchsandbox.com/api/build',`http://127.0.0.1:${port}/ping`,statusURL]);
  retainControl('lost-plan',outcome);
});
for(const mode of ['lost-configure','wrong-cleanup-run'])test(`runProof protocol control refuses cleanup certainty: ${mode}`,{skip:typeof nodeModule.registerHooks!=='function'},async t=>{
  const dir=temporary(t),port=await availablePort(),out=join(dir,'attempt'),fixture=join(dir,`${mode}-mcp.mjs`),callsFile=join(dir,'tool-calls.jsonl');
  const sessionId='vs_protocol_fixture',runId='vr_'+'b'.repeat(32),tunnelId='c'.repeat(48);
  const ownedSandbox={id:'protocol-control-stripe',slug:'stripe',base_url:'https://fetchsandbox.com/sandbox/protocol-control-stripe'};
  const statusURL=`https://fetchsandbox.com/api/mcp/tunnels/${tunnelId}/status`;
  writeFileSync(fixture,`
    import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';
    const tools=['manage_tunnel','validate_integration','plan_rehearsal','install_test_credentials','get_job','run_rehearsal','get_rehearsal','stop_rehearsal'];
    const sessionId=${JSON.stringify(sessionId)},runId=${JSON.stringify(runId)},mode=${JSON.stringify(mode)};
    const send=(id,result)=>console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    const tool=(id,value)=>send(id,{content:[{type:'text',text:JSON.stringify(value)}]});
    let reads=0;
    createInterface({input:process.stdin}).on('line',line=>{
      const r=JSON.parse(line);if(r.id===undefined)return;
      if(r.method==='initialize')send(r.id,{serverInfo:{name:'local-protocol-fixture',version:'0.7.34'}});
      else if(r.method==='tools/list')send(r.id,{tools:tools.map(name=>({name}))});
      else if(r.method==='tools/call'){
        const name=r.params.name,args=r.params.arguments;
        appendFileSync(${JSON.stringify(callsFile)},JSON.stringify({name,args})+'\\n');
        if(name==='manage_tunnel'&&args.action==='open')tool(r.id,{tunnel_id:${JSON.stringify(tunnelId)},app_base_url:'https://fetchsandbox.com/relay/local-protocol-fixture'});
        else if(name==='manage_tunnel'&&args.action==='close')tool(r.id,{closed:true});
        else if(name==='plan_rehearsal')tool(r.id,{session_id:sessionId});
        else if(name==='validate_integration'&&!args.application_config)tool(r.id,{session_id:sessionId,legs:{stripe:{sandbox_id:${JSON.stringify(ownedSandbox.id)},base_url:${JSON.stringify(ownedSandbox.base_url)},api_key:'synthetic-twin-only'}}});
        else if(name==='validate_integration'&&args.application_config){
          if(mode==='lost-configure')process.exit(9);
          else tool(r.id,{session_id:sessionId,run_id:runId,required_secret_names:[]});
        }
        else if(name==='stop_rehearsal')tool(r.id,{session_id:sessionId,run_id:runId,status:'stopping'});
        else if(name==='get_rehearsal'&&reads++===0)tool(r.id,{session_id:sessionId,run_id:'vr_'+'d'.repeat(32),status:'completed',verdict:'inconclusive',checks:[]});
        else console.log(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code:-32000,message:'Controlled end of cleanup observation'}}));
      }
    });
  `);
  const hook=protocolContractHook();let observed;
  try{observed=await controlledProof(t,{bundle:processBundle(dir,{providers:['stripe']}),port,out,extra:{FETCHSANDBOX_MCP_BIN:fixture},absentTunnelStatusURL:statusURL,ownedSandbox});}
  finally{hook.deregister();}
  assert.equal(hook.intercepted(),1,'Only the exact selected contract import should be intercepted');
  const {outcome,requests}=observed,calls=readFileSync(callsFile,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  t.diagnostic(JSON.stringify({producer_control:mode,exit_code:outcome.exit_code,failure:outcome.failure,cleanup:outcome.cleanup,requests:calls.map(c=>c.name),http_requests:requests}));
  assert.equal(calls.filter(c=>c.name==='plan_rehearsal').length,1);
  assert.equal(calls.filter(c=>c.name==='validate_integration'&&c.args.application_config).length,1);
  assert.equal(calls.filter(c=>c.name==='run_rehearsal').length,0);
  assert.equal(requests.some(r=>r.method==='DELETE'),false,'Unconfirmed terminal identity must not authorize provider deletion');
  assert.deepEqual(requests.filter(r=>r.url.includes('/api/sandboxes/')),[{url:`https://fetchsandbox.com/api/sandboxes/${ownedSandbox.id}`,method:'GET'}]);
  assert.equal(outcome.cleanup.attempt_terminal,false);assert.equal(outcome.cleanup.provider_resources_absent,false);
  assert.deepEqual(outcome.cleanup.provider_resources,[]);assert.equal(outcome.cleanup.local_and_relay_ok,false);assert.equal(outcome.cleanup.all_owned_resources_ok,false);
  assert.equal(outcome.cleanup.tunnel_absent,true);assert.equal(outcome.cleanup.application_stopped,true);assert.equal(outcome.cleanup.mcp_stopped,true);
  assert.equal(existsSync(join(out,'stopped.json')),false);assert.equal(existsSync(join(out,'execute.json')),false);
  if(mode==='lost-configure'){
    assert.match(outcome.failure.code,/mcp_exited|mcp_write_failed/);
    assert.equal(calls.some(c=>['stop_rehearsal','get_rehearsal'].includes(c.name)),false);
  }else{
    assert.equal(outcome.failure.code,'configured_secret_inventory_mismatch');
    assert.equal(calls.filter(c=>c.name==='stop_rehearsal').length,1);assert.equal(calls.filter(c=>c.name==='get_rehearsal').length,2);
    for(const c of calls.filter(c=>['stop_rehearsal','get_rehearsal'].includes(c.name)))assert.deepEqual(c.args,{session_id:sessionId,run_id:runId});
  }
  retainControl(mode,outcome);
});
test('runProof cannot remove a different attempt workflow lock',async t=>{
  const dir=temporary(t),port=await availablePort(),lock=join(tmpdir(),'acme-proof-workflow-duplicate-charge-remediation.lock');
  mkdirSync(lock,{mode:0o700});t.after(()=>rmSync(lock,{recursive:true,force:true}));
  const owner={attempt_id:'different-controlled-attempt',pid:process.pid};writeFileSync(join(lock,'owner.json'),JSON.stringify(owner));
  const {outcome,calls}=await controlledProof(t,{bundle:join(dir,'unused.mjs'),port,out:join(dir,'attempt')});
  assert.match(outcome.failure.code,/EEXIST/);assert.deepEqual(calls,[]);
  assert.deepEqual(JSON.parse(readFileSync(join(lock,'owner.json'),'utf8')),owner);
});
