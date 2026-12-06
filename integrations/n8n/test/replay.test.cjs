const assert = require('node:assert/strict');
const test = require('node:test');
const { FetchSandbox } = require('../dist/nodes/FetchSandbox/FetchSandbox.node.js');
const { runReplayOperation: run } = require('../dist/nodes/FetchSandbox/replay.js');

const node = { name: 'FetchSandbox', type: 'n8n-nodes-fetchsandbox.fetchSandbox', typeVersion: 1 };
const runReplayOperation = (...args) => run(node, ...args);

const session_id = 'owned-session';
const run_id = 'vr_' + 'a'.repeat(32);
const job_id = 'b'.repeat(32);
const contract_digest = 'c'.repeat(64);
const ok = (body) => ({ statusCode: 200, body });

test('keeps a safe n8n error on the node when reading a job fails', async () => {
  await assert.rejects(new FetchSandbox().execute.call({
    getNodeParameter: () => 'readReplayJob',
    getNode: () => node,
    getInputData: () => [{ json: { job_id } }],
    getExecutionCancelSignal: () => undefined,
    helpers: {
      httpRequestWithAuthentication: async () => { throw new Error('private transport details'); },
    },
  }), {
    name: 'NodeOperationError',
    message: 'Could not read this FetchSandbox job. Check the connection and read the same job again.',
  });
});

test('plans from the editor workflow selector and from an imported plain ID', async () => {
  const invariant = 'Create one deal even when the lead arrives twice';
  for (const selection of ['lead-intake', { __rl: true, mode: 'id', value: 'lead-intake' }]) {
    const calls = [];
    await new FetchSandbox().execute.call({
      getNodeParameter: (name) => ({
        operation: 'planWorkflowReplay', invariant, workflowId: selection,
      })[name],
      getNode: () => node,
      getInputData: () => [{ json: {} }],
      getExecutionCancelSignal: () => undefined,
      helpers: {
        httpRequestWithAuthentication: async (credential, request) => {
          calls.push({ credential, request });
          return ok({ job_id });
        },
      },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].credential, 'fetchSandboxApi');
    assert.match(calls[0].request.url, /\/n8n\/workflows\/lead-intake\/plan$/);
    assert.deepEqual(calls[0].request.body, { invariant });
  }
});

test('reads the exact job without starting a replacement', async () => {
  const calls = [];
  const send = async (request) => {
    calls.push(request);
    return ok({ status: 'done', contract_digest });
  };
  assert.deepEqual(await runReplayOperation('readReplayJob', { job_id }, '', '', send), {
    job_id, status: 'done', contract_digest,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://fetchsandbox.com/api/mcp/jobs/${job_id}`);
  assert.ok(calls.every((request) => request.disableFollowRedirect));
});

test('requires explicit review before configuring the exact contract', async () => {
  const calls = [];
  const send = async (request) => { calls.push(request); return ok({ session_id, run_id }); };
  const reviewed = { session_id, contract_digest, application_config: { checks: [{ id: 'baseline' }] } };
  await assert.rejects(runReplayOperation('configureReplay', reviewed, '', '', send), /Review and approve/);
  await assert.rejects(runReplayOperation('configureReplay', reviewed, '', 'd'.repeat(64), send), /Review and approve/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await runReplayOperation('configureReplay', reviewed, '', contract_digest, send), {
    session_id, run_id, contract_digest,
  });
  assert.deepEqual(calls[0].body, {
    session_id, suite: 'application_workflow_v1', approved_contract_digest: contract_digest,
    application_config: reviewed.application_config,
  });
  await runReplayOperation('configureReplay', { session_id }, '', contract_digest, send);
  assert.deepEqual(calls[1].body, {
    session_id, suite: 'application_workflow_v1', approved_contract_digest: contract_digest,
  });
});

test('preflight blocks execution and a ready run submits once', async () => {
  for (const ready of [false, true]) {
    const calls = [];
    const send = async (request) => {
      calls.push(request.body);
      return ok(request.body.preflight ? { ready } : { job_id, status: 'running' });
    };
    const result = await runReplayOperation('runReplay', { session_id, run_id }, '', '', send);
    assert.deepEqual(calls[0], { session_id, run_id, preflight: true });
    if (ready) {
      assert.deepEqual(calls[1], { session_id, run_id, execute: true, async_job: true });
      assert.deepEqual(result, { session_id, run_id, job_id, status: 'running' });
    } else {
      assert.equal(calls.length, 1);
      assert.deepEqual(result, { session_id, run_id, ready: false });
    }
  }
});

test('submits the selected workflow and rule without a webhook or session in the n8n input', async () => {
  const request = async (options) => {
    assert.equal(options.url, 'https://fetchsandbox.com/api/mcp/n8n/workflows/LeadFlow/plan');
    assert.deepEqual(options.body, { invariant: 'Keep one deal on duplicate delivery' });
    return ok({ job_id, session_id, status: 'running' });
  };
  const input = { workflow_id: 'LeadFlow' };
  const rule = 'Keep one deal on duplicate delivery';
  assert.deepEqual(await runReplayOperation('planWorkflowReplay', input, rule, '', request), {
    job_id, session_id, status: 'running',
  });
  await assert.rejects(runReplayOperation('planWorkflowReplay', input, rule, '', async () => ({ statusCode: 404 })),
    /Connect an isolated test version/);
});

test('checks and connects only the selected workflow, then prepares a rerun without a new rule', async () => {
  const calls = [];
  const send = async (options) => { calls.push(options); return ok({ status: 'registered' }); };
  const input = { workflow_id: 'SelectedLeadWorkflow' };
  const prepared = { session_id: 'vs_0123456789ab', webhook_replay: { submission_field: 'request_id' } };
  await runReplayOperation('checkWorkflow', input, '', '', send);
  await runReplayOperation('connectWorkflow', { ...input, ...prepared, unrelated: 'discard' }, '', '', send);
  await runReplayOperation('prepareWorkflowReplay', input, '', '', send);
  assert.deepEqual(calls.map(({ method, url, body }) => [method, url.split('/workflows/')[1], body]), [
    ['GET', 'SelectedLeadWorkflow', undefined],
    ['PUT', 'SelectedLeadWorkflow', prepared],
    ['POST', 'SelectedLeadWorkflow/prepare', undefined],
  ]);
});

test('derives a literal test webhook from the selected published workflow and keeps its export local', async () => {
  const webhook = { type: 'n8n-nodes-base.webhook', parameters: { path: 'lead-v2', httpMethod: 'POST' } };
  const workflow_id = 'LeadV2';
  const input = { workflow_id, session_id: 'vs_0123456789ab', webhook_replay: { submission_field: 'request_id' },
    n8n_workflow: { id: workflow_id, active: true, nodes: [webhook], credentials: { unrelated: 'private' } } };
  const calls = [];
  const send = async (options) => { calls.push(options); return ok({ status: 'registered' }); };
  await runReplayOperation('connectWorkflow', input, '', '', send);
  assert.deepEqual(calls[0].body, { session_id: input.session_id,
    webhook_replay: { submission_field: 'request_id', trigger_path: '/webhook/lead-v2' } });
  for (const invalid of [
    { ...input, n8n_workflow: { ...input.n8n_workflow, id: 'wrong-workflow' } },
    { ...input, n8n_workflow: { ...input.n8n_workflow, active: false } },
    { ...input, n8n_workflow: { ...input.n8n_workflow, nodes: [webhook, webhook] } },
    { ...input, n8n_workflow: { ...input.n8n_workflow, nodes: [{ ...webhook, parameters: { ...webhook.parameters, path: '={{ $json.path }}' } }] } },
    { ...input, webhook_replay: { trigger_path: '/webhook/wrong' } },
  ]) await assert.rejects(runReplayOperation('connectWorkflow', invalid, '', '', send));
  assert.equal(calls.length, 1);
});

test('does not retry uncertain requests or surface transport secrets', async () => {
  let calls = 0;
  const send = async () => { calls++; throw new Error('credential should stay private'); };
  await assert.rejects(runReplayOperation('readReplayJob', { job_id }, '', '', send), {
    name: 'NodeOperationError',
    message: 'Could not read this FetchSandbox job. Check the connection and read the same job again.',
  });
  assert.equal(calls, 1);
});
