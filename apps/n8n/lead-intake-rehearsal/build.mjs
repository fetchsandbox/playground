import { writeFileSync } from 'node:fs';
import { advanceLeadIntake } from './machine.mjs';

const [origin, file] = process.argv.slice(2);
if (!origin || !file) throw new Error('Provide the demo origin and output file');
const base = new URL(origin);
if (base.origin !== origin || (base.protocol !== 'https:' &&
  !(base.protocol === 'http:' && ['localhost', '127.0.0.1', 'host.docker.internal'].includes(base.hostname)))) {
  throw new Error('Use an HTTPS origin or an explicit local test origin');
}
const url = origin + '/api/demo/n8n/lead-intake';
const code = advanceLeadIntake.toString() + `
const response = $json;
if (response.status === 'recorded' || response.status === 'incomplete') {
  return [{json: {...response, finished: true}}];
}
if ($runIndex >= 75) throw new Error('The rehearsal did not finish within the allowed steps.');
if (response.status === 'action') {
  return [{json: {finished: false, turn: response.turn, output: advanceLeadIntake(response.input)}}];
}
if ($runIndex > 0 && response.status !== 'waiting') throw new Error('Unexpected demo response.');
return [{json: {finished: false}}];
`;
function node(id, name, type, version, x, y, parameters) {
  return {id, name, type: 'n8n-nodes-base.' + type, typeVersion: version, position: [x, y], parameters};
}
function http(url, jsonBody, parameters = {}) {
  return {method: 'POST', url, sendBody: true, specifyBody: 'json', jsonBody,
    options: {timeout: 12000, redirect: {redirect: {followRedirects: false}}}, ...parameters};
}
const nodes = [
  node('manual', 'When I click Execute Workflow', 'manualTrigger', 1, 0, 0, {}),
  node('start', 'Start FetchSandbox rehearsal', 'httpRequest', 4.2, 220, 0,
    http(url + '/start', '{"template":"n8n-lead-intake-demo-v1"}')),
  node('apply', 'Run the lead workflow', 'code', 2, 460, 0, {jsCode: code}),
  node('done', 'Receipt recorded or run stopped', 'if', 2.2, 700, 0,
    {conditions: {options: {caseSensitive: true, typeValidation: 'strict', version: 2},
      conditions: [{id: 'finished', leftValue: '={{ $json.finished }}', rightValue: true,
        operator: {type: 'boolean', operation: 'true', singleValue: true}}], combinator: 'and'}, options: {}}),
  node('step', 'Continue FetchSandbox rehearsal', 'httpRequest', 4.2, 700, 210,
    http("={{ '" + url + "/step/' + $('Start FetchSandbox rehearsal').first().json.run }}",
      '={{ JSON.stringify($json.turn ? {turn: $json.turn, output: $json.output} : {}) }}', {
        sendHeaders: true, headerParameters: {parameters: [{name: 'Authorization',
          value: "={{ 'Bearer ' + $('Start FetchSandbox rehearsal').first().json.capability }}"}]}})),
  node('summary', 'Open the FetchSandbox receipt', 'code', 2, 960, 0,
    {jsCode: "const {receipt_url, verdict, checks, status} = $json; return [{json: {receipt_url, verdict, checks, status}}];"}),
];
const edge = node => ({node, type: 'main', index: 0});
const connections = {
  [nodes[0].name]: {main: [[edge(nodes[1].name)]]},
  [nodes[1].name]: {main: [[edge(nodes[2].name)]]},
  [nodes[2].name]: {main: [[edge(nodes[3].name)]]},
  [nodes[3].name]: {main: [[edge(nodes[5].name)], [edge(nodes[4].name)]]},
  [nodes[4].name]: {main: [[edge(nodes[2].name)]]},
};
writeFileSync(file, JSON.stringify({
  id: 'fetchsandboxLeadIntakeDemo', name: 'Rehearse a HubSpot lead and Slack alert', active: false,
  nodes, connections, settings: {executionOrder: 'v1', saveDataSuccessExecution: 'none', saveDataErrorExecution: 'none',
    saveManualExecutions: false, executionTimeout: 145},
}, null, 2) + '\n');
