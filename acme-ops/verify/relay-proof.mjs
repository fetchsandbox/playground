#!/usr/bin/env node
/** Execute the existing application contract through the published MCP client.
 * Node 22+, npm run bundle, then npm run proof -- <workflow>.
 * Each invocation owns a fresh private directory; historical receipts are never
 * overwritten. Only reviewed receipt.json/manifest.json are publication inputs.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { requireFreePort, waitForOwnListener } from './runtime-start.mjs';
import { coverage, scope } from './contracts/lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
export const MCP_VERSION = '0.7.34';
const BASE = 'https://fetchsandbox.com';
const PROVIDERS = {stripe:'STRIPE',hubspot:'HUBSPOT',gmail:'GMAIL','google-calendar':'GOOGLE_CALENDAR',slack:'SLACK',zendesk:'ZENDESK',asana:'ASANA',workos:'WORKOS',github:'GITHUB',twilio:'TWILIO',pagerduty:'PAGERDUTY',notion:'NOTION',box:'BOX',square:'SQUARE',openai:'OPENAI','shopify-admin':'SHOPIFY',plaid:'PLAID',datadog:'DATADOG'};
const TRANSPORT = new Set(['PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','TZ','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','http_proxy','https_proxy','all_proxy','no_proxy','NODE_EXTRA_CA_CERTS','SSL_CERT_FILE','SSL_CERT_DIR','SYSTEMROOT']);
const terminalFor = (r,sessionId,runId) => Boolean(terminal(r) && r.session_id===sessionId && r.run_id===runId);
const terminal = r => r && (r.status === undefined || ['completed','done','verified','failed','failing','inconclusive','cancelled'].includes(r.status)) && ['verified','failing','inconclusive'].includes(r.verdict) && Array.isArray(r.checks);
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,ordered(value[k])])) : value;
const hash = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const need = (ok, code) => { if (!ok) throw new Error(code); };

// Redact known opaque values as well as credential fields before any artifact.
export function sanitize(value, secrets = []) {
  if (typeof value === 'string') {
    let text = value;
    for (const secret of secrets) if (typeof secret === 'string' && secret.length > 3) text = text.split(secret).join('[REDACTED]');
    return text.replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, '$1 [REDACTED]');
  }
  if (Array.isArray(value)) return value.map(v => sanitize(v, secrets));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, /^(authorization|cookie|set-cookie|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|token|application_access_token)$/i.test(k) || /(?:_API_KEY|_TOKEN|_SECRET)$/.test(k) ? '[REDACTED]' : sanitize(v,secrets)]));
  return value;
}

export function createAttemptDirectory(path) {
  if (path) { const out = resolve(path); mkdirSync(out, {mode:0o700}); return realpathSync(out); }
  return realpathSync(mkdtempSync(join(tmpdir(), 'acme-proof-'), {encoding:'utf8'}));
}

export function appEnvironment({inherited = process.env, workflow, port, stateFile, appEnv = {}, legs = {}, flowRunId, home}) {
  const env = Object.fromEntries(Object.entries(inherited).filter(([k]) => TRANSPORT.has(k)));
  // Contract settings are reviewed source, not ambient shell settings. Keep the
  // existing explicit LoopLabs fixture settings, but never alternate storage.
  need(!Object.keys(appEnv).some(k => /^(NODE_OPTIONS|NODE_PATH|SECRET_ARN|DYNAMODB_TABLE|AWS_.*|STATE_FILE|WORKFLOW|PORT|HOST|TICK_INTERVAL_MS|HOME|X_FLOW_RUN_ID)$/.test(k)), 'unsafe_contract_environment');
  Object.assign(env, appEnv, {WORKFLOW:workflow,PORT:String(port),HOST:'127.0.0.1',STATE_FILE:stateFile,PROVIDER_RETRIES:'2',HOME:home ?? dirname(stateFile)});
  for (const [provider,leg] of Object.entries(legs)) {
    need(PROVIDERS[provider], 'unsupported_provider_binding');
    const url = new URL(leg.base_url, BASE);
    need(url.origin === BASE && url.pathname.replace(/\/$/,'') === `/sandbox/${leg.sandbox_id}` && !url.search && !url.hash && !url.username && !url.password, 'unsafe_provider_binding');
    need(typeof leg.api_key === 'string' && leg.api_key.length > 0, 'missing_twin_credential');
    const key = PROVIDERS[provider];
    Object.assign(env, {[`${key}_BASE_URL`]:url.href.replace(/\/$/,''),[`${key}_API_KEY`]:leg.api_key,[`${key}_AUTH_SCHEME`]:'bearer'});
  }
  if (flowRunId) env.X_FLOW_RUN_ID = flowRunId;
  return env;
}

export function validateHandoff(creds, {home, sessionId, runId, variableNames}) {
  need(creds?.credentials_installed === true && creds.session_id === sessionId && creds.run_id === runId, 'handoff_identity_mismatch');
  need(Array.isArray(creds.variable_names) && new Set(creds.variable_names).size === creds.variable_names.length && [...creds.variable_names].sort().join('\0') === [...variableNames].sort().join('\0'), 'handoff_variables_mismatch');
  need(typeof creds.credential_file === 'string', 'missing_handoff_file');
  const file = resolve(creds.credential_file), root = resolve(home, '.fetchsandbox', 'handoffs');
  need(dirname(dirname(file)) === root && /^run-[A-Za-z0-9_-]+$/.test(basename(dirname(file))) && basename(file) === 'test.env', 'handoff_path_mismatch');
  // Inspect metadata only; the protected dotenv is consumed by Node, never read.
  for (let p = file; p !== dirname(p); p = dirname(p)) need(!lstatSync(p).isSymbolicLink(), 'handoff_symlink');
  need(lstatSync(file).isFile() && (lstatSync(file).mode & 0o777) === 0o600 && (lstatSync(dirname(file)).mode & 0o777) === 0o700, 'handoff_permissions');
  need(realpathSync(file) === file, 'handoff_realpath_mismatch');
  return file;
}

function checkRows(result, expected) {
  const ids = expected.checkIds;
  need(Array.isArray(ids) && ids.length > 0 && new Set(ids).size === ids.length, 'invalid_expected_checks');
  need(Array.isArray(result?.checks) && result.checks.length === ids.length, 'check_inventory_mismatch');
  const rows = result.checks;
  need(rows.every(c => c && ids.includes(c.id) && ['held','violated','unmeasured'].includes(c.status)) && new Set(rows.map(c => c.id)).size === ids.length, 'check_identity_mismatch');
  need(typeof result.complete === 'boolean' && typeof result.app_verified === 'boolean', 'invalid_verdict_boolean');
  need(['verified','failing','inconclusive'].includes(result.verdict), 'invalid_verdict');
  const passed = result.complete === true && result.app_verified === true && result.verdict === 'verified' && rows.every(c => c.status === 'held');
  need(!result.app_verified || (passed && (result.status === undefined || ['completed','done','verified'].includes(result.status))), 'contradictory_verified_result');
  return {passed,checks:rows.map(c => ({id:c.id,status:c.status}))};
}

export function validateResult(result, expected) {
  need(terminal(result), 'nonterminal_result');
  need(result.session_id === expected.sessionId && result.run_id === expected.runId, 'result_identity_mismatch');
  need(result.scope === 'application_workflow_v1' && result.suite === 'application_workflow_v1', 'result_scope_mismatch');
  need(result.manifest?.app?.app_version === expected.appVersion && result.manifest?.run_id === expected.runId, 'result_app_version_mismatch');
  if (expected.contractChecks) {
    const actual = result.manifest.checks?.filter(c=>expected.checkIds.includes(c.id)).map(c=>{const v=structuredClone(c);if(v.blocker)delete v.blocker.engine_confirmed;return v;});
    need(hash(ordered(actual))===hash(ordered(expected.contractChecks)), 'stored_contract_mismatch');
  }
  return checkRows(result,expected);
}

export function validateStored(snapshot, result, expected) {
  need(snapshot?.sandbox_id === expected.sandboxId && snapshot?.flow_run_id === expected.runId, 'stored_identity_mismatch');
  const stored = snapshot.workflow_result?.receipt_verification;
  need(stored?.scope === 'application_workflow_v1' && stored.app_version?.value === expected.appVersion && stored.app_version?.source === 'declared', 'stored_scope_version_mismatch');
  const a = checkRows(stored,expected), b = checkRows(result,expected);
  need(stored.complete === result.complete && stored.app_verified === result.app_verified && stored.verdict === result.verdict && JSON.stringify([...a.checks].sort((x,y)=>x.id.localeCompare(y.id))) === JSON.stringify([...b.checks].sort((x,y)=>x.id.localeCompare(y.id))), 'stored_result_mismatch');
  return a;
}

const stopping = new WeakMap();
export async function stopChild(child, timeoutMs = 3000) {
  if(!child)return true;
  if(stopping.has(child))return stopping.get(child);
  const operation=stopOwnedChild(child,timeoutMs).catch(()=>false);
  stopping.set(child,operation);
  try{return await operation;}finally{stopping.delete(child);}
}
async function stopOwnedChild(child, timeoutMs) {
  if (!child?.pid) return true;
  const alive = () => {
    if (!child.proofGroup) return child.exitCode === null && child.signalCode === null;
    try {process.kill(-child.pid,0);return true;} catch(e) {if(e.code==='ESRCH')return false;if(e.code==='EPERM')return true;throw e;}
  };
  const kill = signal => {try{if(child.proofGroup)process.kill(-child.pid,signal);else child.kill(signal);}catch(e){if(!['ESRCH','EPERM'].includes(e.code))throw e;}};
  if(!alive())return true;
  for(const signal of ['SIGTERM','SIGKILL']) {
    kill(signal);const end=Date.now()+timeoutMs;
    while(alive()&&Date.now()<end)await sleep(Math.min(25,Math.max(1,end-Date.now())));
    if(!alive())return true;
  }
  return false;
}

export function createMcpClient({command, args = [], env = {}, timeoutMs = 60_000, signal}) {
  const child = spawn(command,args,{env,stdio:['pipe','pipe','pipe'],detached:process.platform !== 'win32'});
  child.proofGroup = process.platform !== 'win32';
  let buffer = '', next = 1, closed = false;
  const pending = new Map();
  const rejectAll = code => {closed=true; for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error(code));}pending.clear();};
  signal?.addEventListener('abort',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('mcp_aborted'));}pending.clear();},{once:true});
  child.on('error',()=>rejectAll('mcp_spawn_failed'));
  child.on('exit',()=>rejectAll('mcp_exited'));
  child.stdin.on('error',()=>rejectAll('mcp_write_failed'));
  child.stderr.on('data',()=>{}); // Never forward credentials from a child error.
  child.stdout.on('data',chunk=>{
    buffer += chunk.toString('utf8');
    if (buffer.length > 16*1024*1024) { rejectAll('mcp_output_limit'); void stopChild(child); return; }
    let i;
    while ((i=buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0,i); buffer=buffer.slice(i+1);
      let msg; try {msg=JSON.parse(line);} catch {continue;}
      if(!msg || typeof msg !== 'object' || Array.isArray(msg))continue;
      const p = pending.get(msg.id); if (!p) continue;
      pending.delete(msg.id);clearTimeout(p.timer);
      msg.error ? p.reject(Error('mcp_rpc_error')) : p.resolve(msg.result);
    }
  });
  function send(method,params,deadlineMs=timeoutMs) {
    if(closed) return Promise.reject(Error('mcp_closed'));
    const id=next++;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('mcp_response_timeout'));},deadlineMs);
      pending.set(id,{resolve,reject,timer});
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    });
  }
  return {child,
    async init(){const v=await send('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'acme-ops-proof',version:'1.1.0'}});child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');return v?.serverInfo;},
    listTools:()=>send('tools/list',{}),
    async call(name,args,deadlineMs){const result=await send('tools/call',{name,arguments:args},deadlineMs);need(result?.isError !== true,'mcp_tool_error');const text=(result?.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('\n');if(!text)return result;try{return JSON.parse(text);}catch{throw Error('mcp_invalid_tool_json');}},
  };
}

function sourceManifest(workflow,bundle) {
  const files = [];
  const walk = dir => {for(const ent of readdirSync(dir,{withFileTypes:true})) {const p=join(dir,ent.name);if(ent.isDirectory())walk(p);else if(ent.isFile())files.push(p);}};
  walk(join(ROOT,'src'));
  files.push(bundle,join(ROOT,'package.json'),join(ROOT,'package-lock.json'),join(HERE,'relay-proof.mjs'),join(HERE,'runtime-start.mjs'),join(HERE,'contracts','lib.mjs'),join(HERE,'contracts',`${workflow}.mjs`));
  const sources = Object.fromEntries([...new Set(files)].sort().map(p=>[relative(ROOT,p),hash(readFileSync(p))]));
  return {source_sha256:hash(sources),files:sources};
}

export async function runProof(workflow, settings = process.env) {
  need(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(workflow??''),'workflow_required');
  const out = createAttemptDirectory(settings.PROOF_OUT_DIR);
  const attemptId = randomUUID(), began = Date.now();
  const home=join(out,'home');mkdirSync(home,{mode:0o700});
  const stateFile=join(out,'state.json'), secrets=[];
  const save=(name,value)=>writeFileSync(join(out,`${name}.json`),JSON.stringify(sanitize(value,secrets),null,2)+'\n',{mode:0o600});
  const log=(...args)=>console.log(new Date().toISOString(),...sanitize(args,secrets));
  const port=Number(settings.PROOF_PORT??8080), maxSeconds=Number(settings.PROOF_TIMEOUT_SECONDS??1500);
  let app,mcp,credentialFile,tunnel,session,runId,final,apiKey,portLock,workflowLock,manifest,receipt,executionSubmitted=false,tunnelRequested=false,sessionRequested=false,providerInventoryConfirmed=false,configurationRequested=false;
  let exitCode=2, failure=null, expected, rawFetch=globalThis.fetch;
  const abort = new AbortController();
  const signalHandler=()=>abort.abort(Error('proof_interrupted'));
  process.once('SIGINT',signalHandler);process.once('SIGTERM',signalHandler);
  const timer=setTimeout(()=>abort.abort(Error('proof_deadline')),Number.isFinite(maxSeconds)?maxSeconds*1000:1000);
  abort.signal.addEventListener('abort',()=>{void stopChild(app);},{once:true});
  globalThis.fetch=(url,opts={})=>rawFetch(url,{...opts,signal:AbortSignal.any([abort.signal,AbortSignal.timeout(45_000),...(opts.signal?[opts.signal]:[])])});
  const fetchJSON=async(path,opts={})=>{const response=await rawFetch(new URL(path,BASE),{...opts,signal:AbortSignal.timeout(15_000),headers:{'User-Agent':'FetchSandbox-acme-proof/1.1',...(apiKey?{Authorization:`Bearer ${apiKey}`} :{}),...opts.headers}});need(response.ok,`readback_http_${response.status}`);return response.json();};
  const call=async(name,args)=>{abort.signal.throwIfAborted();return mcp.call(name,args);};
  async function settle(value,label) {
    let cur=value;
    for(let i=0;i<200;i++) {
      const nt=cur?.next_tool_call;
      const jobId=cur?.job_id ?? ((nt?.name??nt?.tool)==='get_job'?nt.arguments?.job_id:null);
      if(!jobId || !['running','queued','pending'].includes(cur.status)) return cur;
      save(`${label}-job`,{job_id:jobId,status:cur.status});
      await sleep(1500,undefined,{signal:abort.signal});cur=await call('get_job',{job_id:jobId});
    }
    throw Error('job_poll_budget_exhausted');
  }
  async function startApp(contract,legs={},flowRunId) {
    need(await stopChild(app),'application_stop_unconfirmed');
    await requireFreePort(port);
    const env=appEnvironment({inherited:settings,workflow,port,stateFile,appEnv:contract.appEnv,legs,flowRunId,home});
    app=spawn(process.execPath,[...(credentialFile?[`--env-file=${credentialFile}`]:[]),manifest.bundle],{env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});app.proofGroup=process.platform!=='win32';
    const listener=waitForOwnListener(app,port,workflow);
    app.stdout.on('data',()=>{});app.stderr.on('data',()=>{});
    const observed=await listener;
    need(observed?.store==='FileStore' && observed.verifier===Boolean(credentialFile),'application_runtime_binding_mismatch');
    need(JSON.stringify([...(observed.providers??[])].sort())===JSON.stringify(Object.keys(legs).map(p=>({'google-calendar':'calendar','shopify-admin':'shopify'}[p]??p)).sort()),'application_provider_binding_mismatch');
    save('runtime',{pid:app.pid,observed,at:new Date().toISOString()});
    const ping=await globalThis.fetch(`http://127.0.0.1:${port}/ping`);need(ping.ok,'application_ping_failed');
  }
  try {
    need(Number.isInteger(port)&&port>1024&&port<65536,'invalid_proof_port');
    need(Number.isInteger(maxSeconds)&&maxSeconds>=30&&maxSeconds<=3600,'invalid_proof_timeout');
    need(Number(process.versions.node.split('.')[0])>=22,'node22_required');
    portLock=join(tmpdir(),`acme-proof-port-${port}.lock`);mkdirSync(portLock,{mode:0o700});
    writeFileSync(join(portLock,'owner.json'),JSON.stringify({attempt_id:attemptId,pid:process.pid,out_dir:out}),{mode:0o600});
    workflowLock=join(tmpdir(),`acme-proof-workflow-${workflow}.lock`);mkdirSync(workflowLock,{mode:0o700});
    writeFileSync(join(workflowLock,'owner.json'),JSON.stringify({attempt_id:attemptId,pid:process.pid,out_dir:out}),{mode:0o600});
    const bundle=settings.PROOF_BUNDLE?resolve(ROOT,settings.PROOF_BUNDLE):join(ROOT,'dist','main.mjs');need(existsSync(bundle),'bundle_missing');
    process.env.PROOF_NOW=settings.PROOF_NOW??new Date().toISOString();
    const contract=(await import(`./contracts/${workflow}.mjs?attempt=${attemptId}`)).default;
    const commit=execFileSync('git',['rev-parse','HEAD'],{cwd:ROOT,encoding:'utf8'}).trim();
    const version=JSON.parse(readFileSync(join(ROOT,'package.json'),'utf8')).version;
    const appVersion=`acme-ops-${workflow}-${version}-${commit.slice(0,7)}`;
    manifest={attempt_id:attemptId,workflow,source_commit:commit,source_dirty:execFileSync('git',['status','--porcelain'],{cwd:ROOT,encoding:'utf8'}).trim().length>0,app_version:appVersion,app_version_attested:false,bundle,proof_now:process.env.PROOF_NOW,mcp_package:`fetchsandbox-mcp@${MCP_VERSION}`,started_at:new Date(began).toISOString(),...sourceManifest(workflow,bundle),contract_template_sha256:hash({checks:contract.checks,coverage:contract.coverage,scope_review:contract.scope_review,applicationConfig:contract.applicationConfig})};
    save('manifest',manifest);
    apiKey=settings.FETCHSANDBOX_API_KEY??JSON.parse(readFileSync(join(homedir(),'.fetchsandbox','credentials.json'),'utf8')).apiKey;need(typeof apiKey==='string'&&apiKey.length>0,'authentication_missing');secrets.push(apiKey);
    manifest.backend_observed=await fetchJSON('/api/build');save('manifest',manifest);
    await startApp(contract);
    const mcpEnv={...Object.fromEntries(Object.entries(settings).filter(([k])=>TRANSPORT.has(k))),HOME:home,FETCHSANDBOX_BASE_URL:BASE,FETCHSANDBOX_API_KEY:apiKey,npm_config_cache:join(out,'npm-cache')};
    mcp=createMcpClient({command:settings.FETCHSANDBOX_MCP_BIN?process.execPath:'npx',args:settings.FETCHSANDBOX_MCP_BIN?[settings.FETCHSANDBOX_MCP_BIN]:['-y',`fetchsandbox-mcp@${MCP_VERSION}`],env:mcpEnv,timeoutMs:60_000,signal:abort.signal});
    manifest.mcp_observed=await mcp.init();manifest.mcp_source=settings.FETCHSANDBOX_MCP_BIN?'local_build':'npm_package';save('manifest',manifest);
    const tools=await mcp.listTools();save('mcp-tools',{tools:tools.tools?.map(t=>t.name)});
    for(const name of ['manage_tunnel','plan_rehearsal','validate_integration','install_test_credentials','get_job','run_rehearsal','get_rehearsal','stop_rehearsal'])need(tools.tools?.some(t=>t.name===name),'required_mcp_tool_missing');
    // One open request. An uncertain allocation is a cleanup finding, never a retry loop.
    tunnelRequested=true;
    tunnel=await call('manage_tunnel',{action:'open',port,ttl_seconds:Math.min(3600,maxSeconds+120)});save('tunnel',tunnel);
    need(tunnel?.app_base_url&&/^[a-f0-9]{48}$/.test(tunnel.tunnel_id),'tunnel_open_unconfirmed');
    sessionRequested=true;
    const connected=await call('plan_rehearsal',{goal:contract.context.goal,application:{providers:contract.providers,origin:tunnel.app_base_url,version:appVersion,workflow,state_store:'FileStore'}});
    session={session_id:connected.session_id};save('connect',connected);
    need(typeof session.session_id==='string','session_create_unconfirmed');
    // The first guided call only allocates. Read its bindings before any seed
    // traffic; do not invoke its optional planning continuation on every run.
    const handover=await call('validate_integration',{session_id:session.session_id});
    need(handover.session_id===session.session_id,'session_handover_identity_mismatch');
    session.legs=handover.legs;
    for(const leg of Object.values(session.legs??{}))if(leg.api_key)secrets.push(leg.api_key);
    need(JSON.stringify(Object.keys(session.legs??{}).sort())===JSON.stringify([...contract.providers].sort()),'session_provider_inventory_mismatch');
    for(const [provider,leg] of Object.entries(session.legs)) {
      const url=new URL(leg.base_url,BASE),match=url.pathname.match(/^\/sandbox\/([a-zA-Z0-9_-]+)\/?$/);
      need(url.origin===BASE&&match&&!url.search&&!url.hash&&!url.username&&!url.password,'unsafe_provider_binding');
      const owned=await fetchJSON(`/api/sandboxes/${match[1]}`);
      need(owned.id===match[1]&&owned.slug===provider&&new URL(owned.base_url,BASE).pathname.replace(/\/$/,'')===url.pathname.replace(/\/$/,''),'owned_provider_identity_mismatch');
      leg.sandbox_id=owned.id;
    }
    save('session',session);
    appEnvironment({workflow,port,stateFile,legs:session.legs,home});
    providerInventoryConfirmed=true;
    if(contract.seed)save('seed',await contract.seed(session.legs,log,{mcp,sessionId:session.session_id}));
    await startApp(contract,session.legs);
    save('context',{source:'existing_reviewed_contract',context:contract.context,app_version:appVersion,planning_requested:false});
    const application_config={app_version:appVersion,disposable_test_app:true,require_verifier_token:true,coverage_review:coverage(contract.coverage,contract.checks),scope_review:contract.scope_review??scope(contract.checks,contract.evidence),checks:contract.checks,...(contract.applicationConfig??{})};
    manifest.resolved_contract_sha256=hash(application_config);manifest.check_ids=contract.checks.map(c=>c.id);save('manifest',manifest);save('application_config',application_config);
    configurationRequested=true;
    const cfg=await settle(await call('validate_integration',{session_id:session.session_id,suite:'application_workflow_v1',application_config}),'configure');save('configure',cfg);
    runId=cfg.run_id??cfg.attempt?.run_id??cfg.configuration?.run_id??cfg.next_tool_call?.arguments?.run_id;need(typeof runId==='string','configuration_failed');
    const envMapping={...Object.fromEntries(Object.keys(session.legs).filter(p=>p.toUpperCase().replaceAll('-','_')!==PROVIDERS[p]).map(p=>[`${p.toUpperCase().replaceAll('-','_')}_API_KEY`,`${PROVIDERS[p]}_API_KEY`])),...(contract.envMapping??{})};
    const required=['FETCHSANDBOX_VERIFIER_TOKEN',...Object.keys(session.legs).map(p=>`${p.toUpperCase().replaceAll('-','_')}_API_KEY`),...(Array.isArray(application_config.requester_profiles)?application_config.requester_profiles:Object.keys(application_config.requester_profiles??{})).map(p=>`FETCHSANDBOX_${p.toUpperCase()}_TOKEN`),...Object.keys(application_config.event_destinations??{}).map(p=>`FETCHSANDBOX_${p.toUpperCase().replaceAll('-','_')}_WEBHOOK_SECRET`)];
    need(Array.isArray(cfg.required_secret_names)&&[...cfg.required_secret_names].sort().join('\0')===[...required].sort().join('\0'),'configured_secret_inventory_mismatch');
    const names=required.map(n=>envMapping[n]??n);
    need(names.every(n=>/^[A-Z][A-Z0-9_]*(?:_API_KEY|_TOKEN|_WEBHOOK_SECRET)$/.test(n)),'unsafe_handoff_mapping');
    const creds=await settle(await call('install_test_credentials',{session_id:session.session_id,run_id:runId,...(Object.keys(envMapping).length?{env_mapping:envMapping}:{})}),'credentials');
    save('credentials',{variable_names:creds.variable_names,expires_in_seconds:creds.expires_in_seconds,session_id:creds.session_id,run_id:creds.run_id});
    credentialFile=validateHandoff(creds,{home,sessionId:session.session_id,runId,variableNames:names});
    need(!cfg.request_headers?.['X-Flow-Run-Id']||cfg.request_headers['X-Flow-Run-Id']===runId,'flow_header_mismatch');
    await startApp(contract,session.legs,runId);
    const pre=await settle(await call('validate_integration',{session_id:session.session_id,run_id:runId,preflight:true}),'preflight');save('preflight',pre);
    need(pre.status!=='setup_blocked'&&pre.ready===true,'application_preflight_blocked');
    const restarted=new Set();
    expected={sessionId:session.session_id,runId,appVersion,checkIds:manifest.check_ids,contractChecks:application_config.checks,sandboxId:Object.values(session.legs)[0].sandbox_id};
    executionSubmitted=true;
    try {final=await call('run_rehearsal',{session_id:session.session_id,run_id:runId});save('execute',final);} catch(e) {save('execute-uncertain',{code:e.message,execution_submissions:1});}
    // Always observe this exact attempt after uncertainty. Never resubmit.
    for(let i=0;i<600&&!terminal(final);i++) {
      await sleep(2000,undefined,{signal:abort.signal});
      final=await call('get_rehearsal',{session_id:session.session_id,run_id:runId});save('status',final);
      const checkpoint=final.client_checkpoint;
      if(checkpoint&&!restarted.has(JSON.stringify(checkpoint))){restarted.add(JSON.stringify(checkpoint));await startApp(contract,session.legs,runId);}
    }
    save('final',final);
    need(sourceManifest(workflow,manifest.bundle).source_sha256===manifest.source_sha256,'source_changed_during_attempt');
    need(terminal(final)&&final.session_id===expected.sessionId&&final.run_id===runId&&final.suite==='application_workflow_v1','terminal_tool_identity_mismatch');
    const owned=await fetchJSON(`/api/snapshots/${expected.sandboxId}/${runId}`);
    need(owned.sandbox_id===expected.sandboxId&&owned.flow_run_id===runId,'owned_snapshot_identity_mismatch');
    const full=owned.workflow_result?.receipt_verification;
    const measured=validateResult(full,expected);
    save('owned-receipt-binding',{sandbox_id:owned.sandbox_id,flow_run_id:owned.flow_run_id,manifest_sha256:hash(ordered(full.manifest)),contract_checks_matched:true,app_version:full.manifest.app.app_version});
    const receiptURL=new URL(final.receipt_url??final.share_url,BASE);
    need(receiptURL.origin===BASE&&receiptURL.pathname===`/runs/${expected.sandboxId}`&&receiptURL.searchParams.get('flow')===runId,'receipt_url_mismatch');
    const snapshot=await fetchJSON(`/api/snapshots/${expected.sandboxId}/${runId}?summary=true`);
    validateStored(snapshot,final,expected);
    validateStored(snapshot,full,expected);
    const stored=snapshot.workflow_result.receipt_verification;
    save('receipt-readback',{sandbox_id:snapshot.sandbox_id,flow_run_id:snapshot.flow_run_id,snapshotted_at:snapshot.snapshotted_at,summary_only:snapshot.summary_only,result:{scope:stored.scope,app_version:stored.app_version,complete:stored.complete,app_verified:stored.app_verified,verdict:stored.verdict,checks:stored.checks.map(c=>({id:c.id,status:c.status,provider_counts:c.provider_counts}))}});
    receipt={workflow,attempt_id:attemptId,mcp_observed:manifest.mcp_observed,mcp_source:manifest.mcp_source,app_version:appVersion,session_id:session.session_id,run_id:runId,receipt_url:receiptURL.href,verdict:final.verdict,app_verified:final.app_verified,complete:final.complete,checks:final.checks.map(c=>({id:c.id,status:c.status,explanation:c.explanation??null})),recorded_at:new Date().toISOString(),source_sha256:manifest.source_sha256,contract_template_sha256:manifest.contract_template_sha256,resolved_contract_sha256:manifest.resolved_contract_sha256,independent_receipt_readback:true};
    save('receipt',receipt);exitCode=measured.passed?0:1;log('RECEIPT',receiptURL.href);
  } catch(e) {failure={code:abort.signal.aborted?'proof_interrupted_or_deadline':e.message,execution_submitted:executionSubmitted};save('failure',failure);exitCode=2;}
  finally {
    clearTimeout(timer);globalThis.fetch=rawFetch;
    const cleanupEnd=Date.now()+90_000;
    const cleanupSignal=AbortSignal.timeout(90_000);
    const cleanupFetch=(url,options={})=>rawFetch(url,{...options,signal:AbortSignal.any([cleanupSignal,AbortSignal.timeout(15_000)])});
    const cleanup={application_stopped:false,mcp_stopped:false,handoff_removed:false,tunnel_absent:!tunnelRequested,attempt_terminal:(!configurationRequested&&!runId)||terminalFor(final,session?.session_id,runId),provider_resources:[],provider_resources_absent:!sessionRequested,account_key_lifecycle:'external_account_owner'};
    if(configurationRequested&&!runId&&session?.session_id&&mcp?.child.exitCode===null) {
      // Generic configuration may retry internally; the engine refuses a second
      // active attempt. Recover only its returned identity, cancel, never run.
      cleanup.attempt_terminal=false;
      try {
        const status=await mcp.call('validate_integration',{session_id:session.session_id},15000);save('configuration-recovery',status);
        if(status.session_id===session.session_id)runId=status.run_id??status.active_run_id;
        need(typeof runId==='string'&&/^vr_[a-f0-9]{32}$/.test(runId),'configuration_identity_unconfirmed');
        save('recovered-attempt',{session_id:session.session_id,run_id:runId,execution_submitted:false});
      } catch {}
    }
    if(runId&&!terminalFor(final,session?.session_id,runId)&&mcp?.child.exitCode===null&&session?.session_id&&runId){
      try{save('stop',await mcp.call('stop_rehearsal',{session_id:session.session_id,run_id:runId},Math.max(1,Math.min(15000,cleanupEnd-Date.now()))));for(let i=0;i<10&&Date.now()<cleanupEnd;i++){const status=await mcp.call('get_rehearsal',{session_id:session.session_id,run_id:runId},Math.max(1,Math.min(15000,cleanupEnd-Date.now())));if(terminalFor(status,session.session_id,runId)){cleanup.attempt_terminal=true;save('stopped',status);break;}await sleep(1000);}}catch{cleanup.attempt_terminal=false;}
    }
    cleanup.application_stopped=await stopChild(app);
    if(credentialFile&&cleanup.application_stopped){try{rmSync(credentialFile);rmdirSync(dirname(credentialFile));cleanup.handoff_removed=!existsSync(credentialFile);}catch{cleanup.handoff_removed=false;}}else cleanup.handoff_removed=!credentialFile;
    if(tunnel?.tunnel_id){
      try{await mcp.call('manage_tunnel',{action:'close'},3000);}catch{}
      try{
        const read=()=>cleanupFetch(`${BASE}/api/mcp/tunnels/${tunnel.tunnel_id}/status`,{headers:{Authorization:`Bearer ${apiKey}`},signal:AbortSignal.timeout(15_000)});
        let res=await read();
        if(res.ok){await cleanupFetch(`${BASE}/api/mcp/tunnels/${tunnel.tunnel_id}`,{method:'DELETE',headers:{Authorization:`Bearer ${apiKey}`},signal:AbortSignal.timeout(15_000)});res=await read();}
        cleanup.tunnel_absent=res.status===404;
      }catch{cleanup.tunnel_absent=false;}
    }
    cleanup.mcp_stopped=await stopChild(mcp?.child);
    // Delete only exact provider resources returned by this owned session. This
    // does not revoke the caller's account key or delete any shared demo.
    if(session?.session_id && session.legs && cleanup.attempt_terminal && cleanup.application_stopped) {
      for(const leg of Object.values(session.legs)) {
        const sid=leg.sandbox_id;let absent=false;
        try {
          need(typeof sid==='string'&&/^[a-zA-Z0-9_-]+$/.test(sid),'invalid_owned_resource_id');
          const url=`${BASE}/api/sandboxes/${sid}`,options={headers:{Authorization:`Bearer ${apiKey}`}};
          let read=await cleanupFetch(url,options);
          if(read.ok){const deleted=await cleanupFetch(url,{...options,method:'DELETE'});need(deleted.ok,'owned_resource_delete_failed');read=await cleanupFetch(url,options);}
          absent=read.status===404;
        } catch {absent=false;}
        cleanup.provider_resources.push({sandbox_id:sid,absent});
      }
      cleanup.provider_resources_absent=providerInventoryConfirmed&&cleanup.provider_resources.length===Object.keys(session.legs).length&&cleanup.provider_resources.every(r=>r.absent);
    }
    // An allocated handoff whose response was lost stays private and explicit.
    const handoffs=join(home,'.fetchsandbox','handoffs');
    if(existsSync(handoffs)&&readdirSync(handoffs).length)cleanup.handoff_removed=false;
    cleanup.local_and_relay_ok=cleanup.application_stopped&&cleanup.mcp_stopped&&cleanup.handoff_removed&&cleanup.tunnel_absent&&cleanup.attempt_terminal;
    cleanup.all_owned_resources_ok=cleanup.local_and_relay_ok&&cleanup.provider_resources_absent;
    if(!cleanup.all_owned_resources_ok)exitCode=2;
    for(const lock of [portLock,workflowLock])if(lock&&existsSync(join(lock,'owner.json'))){try{if(JSON.parse(readFileSync(join(lock,'owner.json'),'utf8')).attempt_id===attemptId){rmSync(join(lock,'owner.json'));rmdirSync(lock);}}catch{exitCode=2;}}
    save('cleanup',cleanup);save('outcome',{attempt_id:attemptId,workflow,exit_code:exitCode,outcome:exitCode===0?'application_verified':exitCode===1?'application_not_verified':'setup_or_execution_uncertain',application_verdict:receipt?.verdict??null,failure,cleanup,elapsed_seconds:(Date.now()-began)/1000,not_deployed:true});
    process.off('SIGINT',signalHandler);process.off('SIGTERM',signalHandler);
    log('ATTEMPT',out,'exit',exitCode);
  }
  return exitCode;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {process.exitCode=await runProof(process.argv[2]);}
  catch {console.error('Proof setup failed before allocating an attempt. Check workflow and a fresh output directory.');process.exitCode=2;}
}
