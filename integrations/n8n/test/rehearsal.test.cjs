const assert = require('node:assert/strict');
const test = require('node:test');
const { runLeadIntakeRehearsal: runRehearsal } = require('../dist/nodes/FetchSandbox/rehearsal.js');

const node = { name: 'FetchSandbox', type: 'n8n-nodes-fetchsandbox.fetchSandbox', typeVersion: 1 };
const runLeadIntakeRehearsal = (...args) => runRehearsal(node, ...args);

const root = 'https://fetchsandbox.com/api/demo/n8n/lead-intake';
const run = 'n8ndemo_' + 'a'.repeat(48);
const capability = 'b'.repeat(43);
const turn = 'c'.repeat(32);
const receipt = {
  status: 'recorded',
  receipt_url: 'https://fetchsandbox.com/runs/123a?flow=vr_abc123',
  verdict: 'inconclusive',
  checks: [
    { id: 'baseline', status: 'held' },
    { id: 'replay', status: 'held' },
    { id: 'crm_response_loss', status: 'violated' },
  ],
};

function stub(responses) {
  const calls = [];
  const send = async (options) => {
    calls.push(options);
    assert.ok(responses.length, 'unexpected request');
    const [statusCode, body] = responses.shift();
    return { statusCode, body };
  };
  return { calls, send };
}

test('runs the shared decision logic and returns only the measured receipt fields', async () => {
  const { calls, send } = stub([
    [202, { run, capability }],
    [200, { status: 'waiting' }],
    [200, { status: 'action', turn, input: { lead_id: 'new-lead' } }],
    [200, { ...receipt, capability, internal: 'private' }],
  ]);

  assert.deepEqual(await runLeadIntakeRehearsal(send), receipt);
  assert.deepEqual(calls.map(({ url }) => url), [
    root + '/start', ...Array(3).fill(root + '/step/' + run),
  ]);
  assert.deepEqual(calls[0].headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(calls[0].body), { template: 'n8n-lead-intake-demo-v1' });
  assert.equal(calls[1].body, '{}');
  assert.equal(calls[2].body, '{}');
  assert.deepEqual(JSON.parse(calls[3].body), {
    turn,
    output: { context: { lead_id: 'new-lead', stage: 'claimed' }, request: { kind: 'claim' } },
  });
  assert.equal(calls[3].headers.Authorization, 'Bearer ' + capability);
  assert.ok(calls.every((request) => request.disableFollowRedirect));
});

test('shows capacity failure without retrying the start request', async () => {
  const { calls, send } = stub([[429, { detail: 'internal' }]]);
  await assert.rejects(runLeadIntakeRehearsal(send), /shared FetchSandbox demo is busy/);
  assert.equal(calls.length, 1);
});

test('does not replay a step after a conflict', async () => {
  const { calls, send } = stub([[202, { run, capability }], [409, {}]]);
  await assert.rejects(runLeadIntakeRehearsal(send), /could not continue/);
  assert.equal(calls.length, 2);
});

test('does not confuse a completed HTTP exchange with a recorded receipt', async () => {
  const { send } = stub([[202, { run, capability }], [200, { status: 'incomplete' }]]);
  await assert.rejects(runLeadIntakeRehearsal(send), /stopped before recording a receipt/);
});

test('rejects unsupported receipt origins and duplicate check IDs', async () => {
  for (const invalid of [
    { ...receipt, receipt_url: 'https://example.com/runs/a?flow=vr_a' },
    { ...receipt, checks: [receipt.checks[0], receipt.checks[0]] },
  ]) {
    const { send } = stub([[202, { run, capability }], [200, invalid]]);
    await assert.rejects(runLeadIntakeRehearsal(send), /unexpected rehearsal response/);
  }
});

test('does not expose secrets from transport errors', async () => {
  let called = 0;
  const send = async () => {
    if (++called === 1) return { statusCode: 202, body: { run, capability } };
    throw new Error('do not surface this ' + capability);
  };
  await assert.rejects(runLeadIntakeRehearsal(send), {
    name: 'NodeOperationError',
    message: 'Could not reach FetchSandbox. Check the connection and run it again',
  });
});

test('honors cancellation before sending another request', async () => {
  const controller = new AbortController();
  let called = 0;
  const send = async () => {
    called++;
    controller.abort();
    return { statusCode: 202, body: { run, capability } };
  };
  await assert.rejects(runLeadIntakeRehearsal(send, controller.signal), /cancelled/);
  assert.equal(called, 1);
});

test('stops on the existing step budget', async () => {
  const { calls, send } = stub([
    [202, { run, capability }],
    ...Array.from({ length: 75 }, () => [200, { status: 'waiting' }]),
  ]);
  await assert.rejects(runLeadIntakeRehearsal(send), /step limit/);
  assert.equal(calls.length, 76);
});
