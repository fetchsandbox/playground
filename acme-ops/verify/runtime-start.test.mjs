import {test} from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'node:net';import {spawn} from 'node:child_process';import {requireFreePort,waitForOwnListener} from './runtime-start.mjs';
test('refuses an occupied port instead of trusting another runtime ping',async()=>{const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));try{await assert.rejects(requireFreePort(s.address().port),{code:'EADDRINUSE'});}finally{await new Promise(r=>s.close(r));}});
test('requires this child to report the exact workflow and port',async()=>{const p=spawn(process.execPath,['-e',`console.log(JSON.stringify({msg:'listening',port:8197,workflow:'other'}));console.log(JSON.stringify({msg:'listening',port:8197,workflow:'product-cancellation'}))`]);await waitForOwnListener(p,8197,'product-cancellation');});
test('refuses early process failure and wrong listener identity',async()=>{for(const source of ['process.exit(1)',`console.log(JSON.stringify({msg:'listening',port:1,workflow:'wrong'}))`]){const p=spawn(process.execPath,['-e',source]);await assert.rejects(waitForOwnListener(p,8197,'product-cancellation'));}});

// Exercise the real bundle, whose class names can differ from TypeScript names.
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {dirname,join} from 'node:path';import {fileURLToPath} from 'node:url';
import {appEnvironment,stopChild} from './relay-proof.mjs';
test('built application reports FileStore and actual provider aliases',async()=>{
 const reserve=createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 const dir=mkdtempSync(join(tmpdir(),'acme-built-listener-'));
 const legs={'google-calendar':{sandbox_id:'calendar_fixture',base_url:'https://fetchsandbox.com/sandbox/calendar_fixture',api_key:'synthetic-calendar-key'},'shopify-admin':{sandbox_id:'shopify_fixture',base_url:'https://fetchsandbox.com/sandbox/shopify_fixture',api_key:'synthetic-shopify-key'}};
 const env=appEnvironment({inherited:{PATH:process.env.PATH,DYNAMODB_TABLE:'must-not-leak',SECRET_ARN:'must-not-leak',TICK_INTERVAL_MS:'1'},workflow:'duplicate-charge-remediation',port,stateFile:join(dir,'state.json'),home:dir,legs});
 const p=spawn(process.execPath,[join(dirname(fileURLToPath(import.meta.url)),'../dist/main.mjs')],{env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});p.proofGroup=process.platform!=='win32';p.stderr.on('data',()=>{});
 try{const observed=await waitForOwnListener(p,port,'duplicate-charge-remediation');assert.equal(observed.store,'FileStore');assert.deepEqual(observed.providers.sort(),['calendar','shopify']);assert.equal(observed.verifier,false);}finally{assert.equal(await stopChild(p),true);rmSync(dir,{recursive:true,force:true});}
});
