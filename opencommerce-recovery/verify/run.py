#!/usr/bin/env python3
"""External maintainer observer. Application booleans/stdout never grade outcomes."""
import argparse
import concurrent.futures
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
CONTRACT = json.loads((ROOT/'verify/contract.json').read_text())
DOCKER_HOST = 'unix:///Users/raj/.colima/xenon-verification/docker.sock'
PG = 'postgres:16.15-bookworm@sha256:e8a07d2c7579b038938cdba6c539e580e5001caf9ea203d397b5cc83e76bd938'

def digest(b): return hashlib.sha256(b).hexdigest()
def canonical(v): return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def cmd(args, *, data=None, check=True, timeout=60):
    r=subprocess.run(args,input=data,text=True,capture_output=True,timeout=timeout)
    if check and r.returncode:
        # Retain failure category, not SQL, credentials or arbitrary stderr.
        category=next((s for s in ['Connection refused','server closed the connection','database system is starting up',
          'database system is shutting down','password authentication failed','permission denied'] if s in r.stderr),'unclassified')
        raise RuntimeError(f'operation failed: {args[:3]} ({r.returncode}, {category})')
    return r
def docker(*args, **kw): return cmd(['docker',*args],**kw)
def save(path,value):
    tmp=path.with_suffix('.tmp');tmp.write_text(json.dumps(value,indent=2)+'\n')
    with tmp.open('rb') as f: os.fsync(f.fileno())
    tmp.replace(path)
def until(f,timeout=12):
    end=time.monotonic()+timeout;last=None
    while time.monotonic()<end:
        last=f()
        if last:return last
        time.sleep(.12)
    return last

def local_result(receipts, contract, manifest):
    """Check local execution completeness, not business truth or hosted attestation.

    Run.case owns the assertions. This function checks their recorded inventory
    and origin; editable JSON is not an authenticated execution certificate.
    """
    issues=[]
    def require(ok, issue):
        if not ok: issues.append(issue)
    try:
        cases=[c['id'] for c in contract['cases']]
        require(bool(cases) and len(cases)==len(set(cases)), 'contract_case_inventory')
        require(isinstance(manifest['source_sha256'],dict) and bool(manifest['source_sha256']) and
          all(isinstance(k,str) and isinstance(v,str) and len(v)==64 and all(x in '0123456789abcdef' for x in v) for k,v in manifest['source_sha256'].items()), 'source_hash_inventory')
        require(manifest['contract_sha256']==digest(canonical(contract)), 'contract_identity')
        legs=manifest['legs']; labels=[leg['label'] for leg in legs]
        require({'healthy','broken','repaired'}<=set(labels) and set(labels)<={'healthy','broken','repaired',*contract['control_failures']} and
          len(labels)==len(set(labels)) and set(receipts)==set(labels), 'leg_inventory')
        start=datetime.fromisoformat(manifest['started_at']); end=datetime.fromisoformat(manifest['finished_at'])
        require(start.tzinfo is not None and end.tzinfo is not None and start<=end, 'run_time')
        for leg in legs:
            label=leg['label']; r=receipts[label]; required=leg['case_ids']
            require(bool(required) and len(required)==len(set(required)) and set(required)<=set(cases), label+':required_cases')
            require(set(leg['required_failures'])<=set(required), label+':negative_inventory')
            scoped=label in contract['control_failures']
            require(required==(contract['control_cases'] if scoped else cases), label+':contract_inventory')
            require(leg['required_failures']==contract['control_failures'].get(label,contract['broken_required_failures'] if label=='broken' else []), label+':contract_negative_inventory')
            for key in ('run_id','contract_sha256','assertion_implementation_sha256','source_revision','source_sha256'):
                require(bool(manifest[key]) and r[key]==manifest[key], label+':'+key)
            require(r['leg']==label and r['workflow']==contract['workflow'] and r['available'] is True, label+':execution_identity')
            require(start<=datetime.fromisoformat(r['started_at'])<=datetime.fromisoformat(r['finished_at'])<=end, label+':time')
            observed=r['cases']; ids=[c['name'] for c in observed]
            require(len(ids)==len(set(ids)) and set(ids)==set(required), label+':observed_cases')
            require(all(type(c['held']) is bool for c in observed), label+':boolean_outcomes')
            for c in observed:
                state=c['observed'].get('state', c['observed'].get('after'))
                require(isinstance(state,dict) and all(type(state.get(k)) is int and state[k]>=0 for k in ('inbox','outbox_pending','messages','attempts')) and isinstance(state.get('routes'),list), label+':observation')
                if isinstance(state,dict) and isinstance(state.get('routes'),list):
                    require(all(isinstance(row,dict) and all(isinstance(row.get(k),str) for k in ('event_id','shopper_id','thread_id','text')) for row in state['routes']), label+':observation_rows')
                    origin=state['observation']
                    require(origin['run_id']==manifest['run_id'] and origin['leg']==label and
                      datetime.fromisoformat(r['started_at'])<=datetime.fromisoformat(origin['observed_at'])<=datetime.fromisoformat(r['finished_at']), label+':observation_origin')
            require(type(r['exit_code']) is int and r['exit_code'] in (0,1), label+':execution_exit')
            require(r['exit_code']==(0 if observed and all(c['held'] is True for c in observed) else 1), label+':exit_consistency')
            require(isinstance(r['cleanup'],dict) and r['cleanup'].get('containers_remaining') is False and r['cleanup'].get('networks_remaining') is False, label+':cleanup')
            runtime=r['runtime']
            require(runtime['app_image_id']==leg['image_id'], label+':image_identity')
            require(runtime['internal_network'] is True and runtime['host_mounts']==[] and runtime['published_ports']=={} and runtime['no_provider_credentials'] is True, label+':isolation')
            build=runtime['delivery_build'];delivery='delivery-naive.mjs' if label=='broken' else 'delivery.mjs'
            require(build['control']==(label if scoped else 'none') and build['delivery_source']==delivery, label+':control_identity')
            require(build['source_sha256']==manifest['source_sha256']['src/'+delivery] and
              build['transformer_sha256']==manifest['source_sha256']['src/build-delivery.mjs'], label+':build_source_identity')
    except (KeyError,TypeError,ValueError,AttributeError):
        issues.append('missing_or_malformed_evidence')
    if issues:
        return {'state':'inconclusive','exit_code':2,'issues':sorted(set(issues)), 'scope':'local execution records; no hosted attestation'}
    for leg in legs:
        r=receipts[leg['label']]; failed={c['name'] for c in r['cases'] if not c['held']}
        if leg['label'] in contract['control_failures']:
            require(set(leg['required_failures'])==failed, leg['label']+':control_outcomes_differ')
        elif leg['required_failures']:
            require(set(leg['required_failures'])<=failed, leg['label']+':negative_control_not_detected')
        else:
            require(not failed, leg['label']+':business_checks_failed')
    return {'state':'failed' if issues else 'passed','exit_code':1 if issues else 0,'issues':issues,
      'controls_executed':sorted(set(labels)&set(contract['control_failures'])),
      'controls_not_executed':sorted(set(contract['control_failures'])-set(labels)),
      'scope':'local execution records; no hosted attestation'}

class Run:
    def __init__(self,label,image,out,manifest=None,case_ids=None):
        self.label,self.image,self.out=label,image,out
        self.case_ids=[c['id'] for c in CONTRACT['cases']] if case_ids is None else case_ids
        self.prefix=f'fsoc-{label}-{secrets.token_hex(4)}'
        self.net=self.prefix+'-net';self.pg=self.prefix+'-db';self.sink=self.prefix+'-sink';self.observer=self.prefix+'-observer'
        self.names=[];self.apps=[]
        self.app_pw=secrets.token_hex(18);self.sink_pw=secrets.token_hex(18)
        self.webhook=secrets.token_hex(24);self.sink_token=secrets.token_hex(24)
        self.receipt={'schema_version':1,'workflow':CONTRACT['workflow'],'leg':label,
          'contract_sha256':digest(canonical(CONTRACT)),'assertion_implementation_sha256':digest(Path(__file__).read_bytes()),
          'available':False,'exit_code':2,'cases':[],'scope':CONTRACT['scope'],'sdk':CONTRACT['sdk'],
          'started_at':datetime.now(timezone.utc).isoformat(),'owner_release_approval':False,
          'source_revision':cmd(['git','rev-parse','HEAD'],check=False).stdout.strip()}
        if manifest:
            self.receipt.update({k:manifest[k] for k in ('run_id','contract_sha256','assertion_implementation_sha256','source_revision','source_sha256')})
    def sql(self,db,sql):
        r=docker('exec','-i',self.pg,'psql','-X','-v','ON_ERROR_STOP=1','-U','postgres','-d',db,'-At',data=sql,timeout=15)
        return r.stdout.strip()
    def number(self,db,sql):return int(self.sql(db,sql))
    def container(self,name,env,command):
        self.names.append(name)
        argv=['run','-d','--name',name,'--network',self.net,'--read-only','--tmpfs','/tmp:rw,noexec,nosuid,size=32m',
          '--cap-drop','ALL','--security-opt','no-new-privileges','--memory','256m','--memory-swap','256m','--cpus','1','--pids-limit','80']
        for k,v in env.items():argv.extend(['-e',f'{k}={v}'])
        docker(*argv,self.image,*command)
    def request(self,name,path='/health',event=None,*,invalid=False,stale=False):
        data={'url':f'http://{name}:8080{path}'}
        if event is not None:
            body=json.dumps(event,separators=(',',':'));stamp=str(int(time.time())-(600 if stale else 0))
            sig=hmac.new(self.webhook.encode(),f'{stamp}.{body}'.encode(),hashlib.sha256).hexdigest()
            data.update(method='POST',body=body,headers={'content-type':'application/json',
              'agentcard-signature':f't={stamp},v1={"0"*64 if invalid else sig}'})
        response=json.loads(docker('exec','-i',self.observer,'node','verify/request.mjs',data=json.dumps(data),timeout=8).stdout)
        if path!='/health' and type(response.get('status')) is not int:raise RuntimeError('request_observation_unavailable')
        return response
    def start(self):
        docker('network','create','--internal',self.net)
        self.names.append(self.pg)
        docker('run','-d','--name',self.pg,'--network',self.net,'--memory','384m','--cpus','1','--pids-limit','120',
          '--tmpfs','/var/lib/postgresql/data:rw,size=192m','-e','POSTGRES_HOST_AUTH_METHOD=trust',PG)
        # The image's temporary initialization server accepts Unix sockets before
        # shutting down. Only the final server listens on TCP. Do not race it.
        if not until(lambda:docker('exec',self.pg,'pg_isready','-h','127.0.0.1','-U','postgres',check=False).returncode==0):raise RuntimeError('postgres_not_ready')
        self.receipt['setup_stage']='schema_initialization'
        schema=(ROOT/'verify/schema.sql').read_text().replace(":'app_password'",f"'{self.app_pw}'").replace(":'sink_password'",f"'{self.sink_pw}'")
        self.sql('postgres',schema)
        # Enforce password auth after first setup; only disposable private database.
        docker('exec',self.pg,'sh','-c',"printf 'local all all trust\nhost all all all scram-sha-256\n' > /var/lib/postgresql/data/pg_hba.conf")
        self.sql('postgres','SELECT pg_reload_conf();')
        self.receipt['setup_stage']='sink_and_observer'
        self.container(self.observer,{},['sleep','infinity'])
        self.container(self.sink,{'DATABASE_URL':f'postgres://sink:{self.sink_pw}@{self.pg}:5432/sink','SINK_TOKEN':self.sink_token},['node','src/sink.mjs'])
        if not until(lambda:self.request(self.sink)['status']==200):raise RuntimeError('sink_not_ready')
        self.receipt['available']=True
    def stop_apps(self):
        for a in self.apps:docker('rm','-f',a,check=False)
        self.apps=[]
    def apps_up(self,phase=None,event_id=None):
        for i in range(2):
            name=f'{self.prefix}-app-{secrets.token_hex(3)}';self.apps.append(name)
            env={'DATABASE_URL':f'postgres://app:{self.app_pw}@{self.pg}:5432/app','SINK_URL':f'http://{self.sink}:8080',
              'SINK_TOKEN':self.sink_token,'AGENTCARD_WEBHOOK_SECRET':self.webhook}
            if i==0 and phase:env.update(DEMO_FAULT_PHASE=phase,DEMO_FAULT_EVENT=event_id)
            self.container(name,env,[])
            if not until(lambda:self.request(name)['status']==200):raise RuntimeError('app_not_ready')
        if not self.receipt.get('runtime'):
            x=json.loads(docker('inspect',self.apps[0]).stdout)[0];h=x['HostConfig']
            self.receipt['runtime']={'internal_network':json.loads(docker('network','inspect',self.net).stdout)[0]['Internal'],
              'host_mounts':x['Mounts'],'published_ports':h['PortBindings'] or {},'app_image_id':x['Image'],
              'cap_drop':h['CapDrop'],'security_opt':h['SecurityOpt'],'readonly_root':h['ReadonlyRootfs'],
              'memory':h['Memory'],'pids_limit':h['PidsLimit'],'nanocpus':h['NanoCpus'],
              'no_provider_credentials':True,'mode':'sandbox-fixture-only'}
            self.receipt['runtime']['postgres_image_id']=json.loads(docker('inspect',self.pg).stdout)[0]['Image']
            self.receipt['runtime']['postgres_version']=docker('exec',self.pg,'postgres','--version').stdout.strip()
            self.receipt['runtime']['node_version']=docker('exec',self.observer,'node','--version').stdout.strip()
            self.receipt['runtime']['delivery_build']=json.loads(docker('exec',self.observer,'cat','delivery-build.json').stdout)
            # Assert transport isolation; these are controls, not business outcomes.
            if self.receipt['runtime']['host_mounts'] or self.receipt['runtime']['published_ports']:raise RuntimeError('isolation_contract_failed')
    def reset(self):
        self.stop_apps()
        self.sql('app','TRUNCATE inbox,outbox,rejections;')
        self.sql('sink','TRUNCATE messages,attempts,controls;')
    def message(self,eid,shopper='a',thread=None,text='Your test order was confirmed.'):
        return {'id':eid,'type':'purchase.message','created':CONTRACT['input_created_epoch'],'livemode':False,
          'data':{'kind':'order_placed','user_id':f'provider-{shopper}','external_user_id':f'shopper-{shopper}',
            'thread_id':thread or f'thread-{shopper}','text':text,'connection':{'client_id':'demo-client'},
            'facts':{'order_id':f'order-{eid}','merchant_name':'Demo Store','currency':'usd','total_cents':2500}}}
    def state(self):
        state={'inbox':self.number('app','SELECT count(*) FROM inbox;'),
          'outbox_pending':self.number('app','SELECT count(*) FROM outbox WHERE delivered_at IS NULL;'),
          'messages':self.number('sink','SELECT count(*) FROM messages;'),
          'attempts':self.number('sink','SELECT count(*) FROM attempts;'),
          'routes':json.loads(self.sql('sink',"SELECT coalesce(json_agg(x ORDER BY event_id),'[]') FROM (SELECT event_id,shopper_id,thread_id,text FROM messages) x;"))}
        state['observation']={'run_id':self.receipt.get('run_id',self.prefix),'leg':self.label,
          'database_container':self.pg,'observed_at':datetime.now(timezone.utc).isoformat(),
          'method':'fresh psql processes after trigger; synthetic local fixture'}
        return state
    def settled(self,count,timeout=3):
        until(lambda:self.number('sink','SELECT count(*) FROM messages;')>=count,timeout)
        time.sleep(.35)
        return self.state()
    def exact_messages(self,state,events):
        expected=sorted([{'event_id':e['id'],'shopper_id':e['data']['external_user_id'],
          'thread_id':e['data']['thread_id'],'text':e['data']['text']} for e in events],key=lambda r:r['event_id'])
        return state['messages']==len(expected) and state['routes']==expected and state['outbox_pending']==0
    def paused(self,app,phase):
        if not until(lambda:f'"checkpoint":"{phase}"' in docker('logs',app).stdout.replace(' ',''),4):raise RuntimeError('fault_checkpoint_not_reached')
    def case(self,name):
        self.reset();eid='evt_'+self.receipt.get('run_id',self.prefix)+'_'+name;event=self.message(eid);details={};expected={}
        if name in ('crash_after_inbox','crash_after_sink'):
            phase='after-inbox' if name=='crash_after_inbox' else 'after-sink'
            # Only one worker may claim this event until the observed crash.
            self.apps_up(phase,eid);docker('rm','-f',self.apps.pop())
            ack=self.request(self.apps[0],'/webhooks/agentcard',event);self.paused(self.apps[0],phase)
            before=self.state();victim=self.apps[0];docker('kill','--signal','KILL',victim)
            killed=json.loads(docker('inspect',victim).stdout)[0]['State']['ExitCode']
            self.stop_apps();self.apps_up();after=self.settled(1)
            expected={'ack':200,'crash_exit':137,'messages_before':0 if phase=='after-inbox' else 1,'messages_after':1}
            details={'ack':ack['status'],'crash_exit':killed,'messages_before':before['messages'],'messages_after':after['messages'],
              'inbox_before':before['inbox'],'after':after,'redeliveries_after_restart':0}
            held=all(details[k]==v for k,v in expected.items()) and before['inbox']==1 and self.exact_messages(after,[event])
        else:
            self.apps_up();a,b=self.apps
            if name=='same_worker_replay':
                replies=[self.request(a,'/webhooks/agentcard',event) for _ in range(2)];s=self.settled(1)
                held=all(r['status']==200 for r in replies) and self.exact_messages(s,[event])
            elif name in ('cross_worker_replay','distinct_event_same_thread'):
                first=self.request(a,'/webhooks/agentcard',event);before=self.settled(1)
                second=self.request(b,'/webhooks/agentcard',event)
                events=[event]
                if name=='distinct_event_same_thread':
                    next_event=self.message(eid+'_next',text='Your second test order was shipped.')
                    events.append(next_event);third=self.request(b,'/webhooks/agentcard',next_event)
                    details['distinct_http_status']=third['status']
                s=self.settled(len(events))
                details.update(first_state=before,http_statuses=[first['status'],second['status']])
                held=first['status']==second['status']==200 and self.exact_messages(before,[event]) and self.exact_messages(s,events)
                if name=='distinct_event_same_thread':held=held and third['status']==200
            elif name=='concurrent_workers':
                with concurrent.futures.ThreadPoolExecutor(2) as pool:replies=list(pool.map(lambda n:self.request(n,'/webhooks/agentcard',event),[a,b]))
                s=self.settled(1);held=all(r['status']==200 for r in replies) and self.exact_messages(s,[event])
            elif name=='restart_replay':
                first=self.request(a,'/webhooks/agentcard',event);self.settled(1)
                self.stop_apps();self.apps_up();second=self.request(self.apps[0],'/webhooks/agentcard',event);s=self.settled(1)
                held=first['status']==second['status']==200 and self.exact_messages(s,[event])
            elif name in ('sink_failure','lost_sink_response'):
                action='fail-once' if name=='sink_failure' else 'lose-response'
                self.sql('sink',f"INSERT INTO controls VALUES('{eid}','{action}');")
                reply=self.request(a,'/webhooks/agentcard',event);s=self.settled(1)
                held=reply['status']==200 and self.exact_messages(s,[event]) and s['attempts']>=2
            elif name in ('invalid_signature','stale_signature','expired_message'):
                if name=='expired_message':event['data']['facts']['valid_until']='2000-01-01T00:00:00Z'
                reply=self.request(a,'/webhooks/agentcard',event,invalid=name=='invalid_signature',stale=name=='stale_signature')
                s=self.settled(0);held=reply['status']==(200 if name=='expired_message' else 400) and self.exact_messages(s,[]) and s['inbox']==0
            elif name=='shopper_thread_isolation':
                events=[event,self.message(eid+'_b','b',text='Shopper B update.'),self.message(eid+'_a2','a','thread-a2',text='Second thread update.'),self.message(eid+'_mismatch','a','thread-b')]
                replies=[self.request(a,'/webhooks/agentcard',e) for e in events];s=self.settled(3)
                held=all(r['status']==200 for r in replies) and self.exact_messages(s,events[:3])
            elif name=='conflicting_event':
                self.request(a,'/webhooks/agentcard',event);self.settled(1)
                changed=self.message(eid,text='Different order outcome.');reply=self.request(b,'/webhooks/agentcard',changed);s=self.settled(1)
                held=reply['status']==500 and self.exact_messages(s,[event])
            elif name=='database_failure_retry':
                self.sql('postgres',"ALTER ROLE app NOLOGIN;SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='app';")
                failed=self.request(a,'/webhooks/agentcard',event)
                self.sql('postgres','ALTER ROLE app LOGIN;')
                recovered=self.request(a,'/webhooks/agentcard',event);s=self.settled(1)
                held=failed['status']==500 and recovered['status']==200 and self.exact_messages(s,[event])
                details['unavailable_status']=failed['status'];details['recovered_status']=recovered['status']
            else:raise RuntimeError('unknown_case')
            details.update(state=s)
            if 'reply' in locals():details['http_status']=reply['status']
            if 'replies' in locals():details['http_statuses']=[r['status'] for r in replies]
        return {'name':name,'held':bool(held),'expected':expected or next(c['expected'] for c in CONTRACT['cases'] if c['id']==name),'observed':details}
    def cleanup(self):
        for n in reversed(self.names):docker('rm','-f',n,check=False,timeout=15)
        docker('network','rm',self.net,check=False)
        containers=docker('ps','-a','--filter',f'name={self.prefix}','--format','{{.Names}}').stdout.strip()
        networks=docker('network','ls','--filter',f'name={self.net}','--format','{{.Name}}').stdout.strip()
        self.receipt['cleanup']={'containers_remaining':bool(containers),'networks_remaining':bool(networks)}
    def execute(self):
        self.out.mkdir(parents=True,exist_ok=False)
        try:
            self.start()
            if not self.case_ids:raise RuntimeError('empty_case_inventory')
            for case_id in self.case_ids:
                self.receipt['setup_stage']='case:'+case_id
                result=self.case(case_id);self.receipt['cases'].append(result)
                save(self.out/'receipt.json',self.receipt)
                print(self.label,case_id,'PASS' if result['held'] else 'FAIL',flush=True)
            self.receipt['exit_code']=0 if all(c['held'] for c in self.receipt['cases']) else 1
        except Exception as e:
            self.receipt['error_class']=type(e).__name__;self.receipt['error_stage']='setup_or_controller';self.receipt['exit_code']=2
            print(self.label,'SETUP/CONTROLLER ERROR',str(e),flush=True)
        finally:
            self.receipt['execution_exit_code']=self.receipt['exit_code']
            try:
                self.cleanup()
                if self.receipt['cleanup']!={'containers_remaining':False,'networks_remaining':False}:self.receipt['exit_code']=2
            except Exception as e:
                self.receipt['cleanup']={'containers_remaining':None,'networks_remaining':None}
                self.receipt['cleanup_error_class']=type(e).__name__;self.receipt['exit_code']=2
            self.receipt['finished_at']=datetime.now(timezone.utc).isoformat();save(self.out/'receipt.json',self.receipt)
        return self.receipt

def main():
    p=argparse.ArgumentParser();p.add_argument('--out',required=True);p.add_argument('--fixed-image',required=True);p.add_argument('--broken-image',required=True)
    p.add_argument('--engine-root',help='Optional maintained private FetchSandbox engine checkout; no replacement gate is included')
    p.add_argument('--allow-local-demo-host',action='store_true',help='Explicitly use your own disposable local Docker daemon; never a production daemon')
    p.add_argument('--control-image',action='append',default=[],metavar='CONTROL=IMAGE',help='Optional controlled application image; separate scoped leg under this contract')
    a=p.parse_args()
    selected_host=os.environ.get('DOCKER_HOST','')
    if selected_host!=DOCKER_HOST and not (a.allow_local_demo_host and selected_host.startswith('unix://')):
        print('SETUP ERROR: dedicated local Docker host required; set DOCKER_HOST and explicitly pass --allow-local-demo-host for your own disposable daemon',file=sys.stderr)
        return 2
    out=Path(a.out).resolve();out.mkdir(parents=True,exist_ok=False)
    source_files=sorted(p for p in ROOT.rglob('*') if p.is_file() and
      (p.parent==ROOT and p.name in ('Dockerfile','package.json','package-lock.json') or
       p.parent in (ROOT/'src',ROOT/'verify') and p.suffix in ('.mjs','.py','.sql','.json')))
    manifest={'schema_version':1,'run_id':secrets.token_hex(16),'started_at':datetime.now(timezone.utc).isoformat(),
      'contract_sha256':digest(canonical(CONTRACT)),'assertion_implementation_sha256':digest(Path(__file__).read_bytes()),
      'source_revision':cmd(['git','-C',str(ROOT),'rev-parse','HEAD']).stdout.strip(),
      'working_tree_dirty':bool(cmd(['git','-C',str(ROOT),'status','--porcelain']).stdout.strip()),
      'source_sha256':{str(p.relative_to(ROOT)):digest(p.read_bytes()) for p in source_files},
      'command':[sys.executable,*sys.argv],'legs':[],'deployed':False}
    receipts={};images=[('healthy',a.fixed_image),('broken',a.broken_image),('repaired',a.fixed_image)]
    for value in a.control_image:
        label,sep,image=value.partition('=')
        if not sep or label not in CONTRACT['control_failures'] or label in {x[0] for x in images}:
            p.error('control image must use one unique declared CONTROL=IMAGE')
        images.append((label,image))
    try:
        for label,image in images:
            image_id=json.loads(docker('image','inspect',image).stdout)[0]['Id']
            manifest['legs'].append({'label':label,'image_id':image_id,
              'case_ids':CONTRACT['control_cases'] if label in CONTRACT['control_failures'] else [c['id'] for c in CONTRACT['cases']],
              'required_failures':CONTRACT['control_failures'].get(label,CONTRACT['broken_required_failures'] if label=='broken' else [])})
        save(out/'manifest.json',manifest);save(out/'contract.json',CONTRACT)
        for leg in manifest['legs']:
            receipts[leg['label']]=Run(leg['label'],leg['image_id'],out/leg['label'],manifest,leg['case_ids']).execute()
    except Exception as e:
        manifest['setup_error_class']=type(e).__name__
    manifest['finished_at']=datetime.now(timezone.utc).isoformat();save(out/'manifest.json',manifest);save(out/'contract.json',CONTRACT)
    result=local_result(receipts,CONTRACT,manifest)
    save(out/'local-result.json',result)
    if a.engine_root and result['exit_code']!=2:
        sys.path[:0]=[a.engine_root,str(Path(a.engine_root)/'backend')]
        from verification_factory.comparison import compare_control_receipts
        comparison=compare_control_receipts(receipts['healthy'],receipts['broken'],receipts['repaired'],
          expected_cases=frozenset(c['id'] for c in CONTRACT['cases']),scope=CONTRACT['scope']+'; controlled integration defect, not an Agentcard defect')
    else:
        comparison={'scope':CONTRACT['scope'],'state':'not_executed',
          'reason':'Public scenario execution only. The maintained FetchSandbox comparison engine is not distributed in this example.',
          'gate':None,'owner_release_approval':False}
    save(out/'comparison.json',comparison);save(out/'contract.json',CONTRACT)
    # Reopen every persisted receipt; command success is not a readback substitute.
    readback={k:json.loads((out/k/'receipt.json').read_text())==v for k,v in receipts.items()}
    save(out/'readback.json',readback)
    print(json.dumps(comparison),flush=True)
    if not all(readback.values()):return 2
    if result['exit_code']!=0:return result['exit_code']
    if a.engine_root:
        return 0 if comparison['gate']['green_allowed'] else 2
    # Ordinary application test exit status, not a substitute proof verdict.
    return result['exit_code']

if __name__=='__main__':
    try:
        code=main()
    except Exception as error:
        print('SETUP/RESULT ERROR: '+type(error).__name__,file=sys.stderr)
        code=2
    sys.exit(code)
