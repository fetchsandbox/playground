import type { IDataObject, IHttpRequestOptions } from 'n8n-workflow';
import { RehearsalError } from './rehearsal';

const endpoint = 'https://fetchsandbox.com/api/mcp/';
type Transport = (options: IHttpRequestOptions) => Promise<unknown>;

function record(value: unknown): IDataObject {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new RehearsalError('Expected a FetchSandbox rehearsal object');
	}
	return value as IDataObject;
}

function identity(value: unknown, pattern: RegExp, label: string): string {
	if (typeof value !== 'string' || !pattern.test(value)) throw new RehearsalError(`Missing or invalid ${label}`);
	return value;
}

function connectionBinding(input: IDataObject, workflowId: string): IDataObject {
	const binding = record(input.webhook_replay);
	if (input.n8n_workflow === undefined) return binding;
	const workflow = record(input.n8n_workflow);
	if (workflow.id !== workflowId || workflow.active !== true || !Array.isArray(workflow.nodes)) {
		throw new RehearsalError('Use the published version of the selected test workflow');
	}
	const triggers = workflow.nodes.map(record).filter((node) => {
		if (node.type !== 'n8n-nodes-base.webhook' || node.disabled === true) return false;
		const parameters = record(node.parameters);
		return parameters.httpMethod === 'POST' && parameters.multipleMethods !== true;
	});
	if (triggers.length !== 1) throw new RehearsalError('Select a test workflow with one enabled POST Webhook trigger');
	const triggerPath = identity(record(triggers[0].parameters).path,
		/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/, 'literal test webhook path');
	const discovered = '/webhook/' + triggerPath;
	if (binding.trigger_path !== undefined && binding.trigger_path !== discovered) {
		throw new RehearsalError('The prepared test route differs from the selected published workflow');
	}
	return { ...binding, trigger_path: discovered };
}

export async function runReplayOperation(
	operation: string, input: IDataObject, invariant: string, reviewedVersion: string,
	send: Transport, signal?: AbortSignal,
): Promise<IDataObject> {
	const call = async (method: 'GET' | 'POST' | 'PUT', path: string, body?: IDataObject) => {
		if (signal?.aborted) throw new RehearsalError('The FetchSandbox operation was cancelled');
		try {
			const response = record(await send({ url: endpoint + path, method, body, json: true,
				timeout: 15_000, abortSignal: signal, maxResponseBodyBytes: 512 * 1024, disableFollowRedirect: true,
				returnFullResponse: true, ignoreHttpStatusErrors: true }));
			return response;
		} catch {
			// eslint-disable-next-line @n8n/community-nodes/require-node-api-error
			throw new RehearsalError(method === 'GET'
				? 'Could not read this FetchSandbox job. Check the connection and read the same job again.'
				: 'Could not confirm the FetchSandbox operation. Check the existing session before submitting again.');
		}
	};
	const request = async (method: 'GET' | 'POST' | 'PUT', path: string, body?: IDataObject) => {
		const response = await call(method, path, body);
		const code = response.statusCode;
		if (code === 404 && path.startsWith('n8n/workflows/')) {
			throw new RehearsalError('Connect an isolated test version of the selected workflow first');
		}
		if (code === 401) throw new RehearsalError('Check your FetchSandbox account credential');
		if (code === 409 && path.startsWith('n8n/workflows/')) {
			throw new RehearsalError('The test connection changed or expired. Check the connection before starting again.');
		}
		if (code === 409) throw new RehearsalError('The connection or contract changed. Review it again before running the check.');
		if (code === 422 && method === 'PUT') throw new RehearsalError('Check the prepared workflow connection and its observable provider effects');
		if (code === 429) throw new RehearsalError('FetchSandbox is at capacity. Check the existing job or try again later.');
		if (typeof code !== 'number' || code < 200 || code >= 300) {
			throw new RehearsalError('FetchSandbox rejected this operation. Check the existing session before submitting again.');
		}
		return record(response.body);
	};
	if (operation === 'checkWorkflow' || operation === 'connectWorkflow' || operation === 'prepareWorkflowReplay') {
		const workflow = identity(input.workflow_id, /^[a-zA-Z0-9_-]{1,100}$/, 'selected n8n workflow');
		const path = 'n8n/workflows/' + workflow;
		if (operation === 'checkWorkflow') return request('GET', path);
		if (operation === 'prepareWorkflowReplay') return request('POST', path + '/prepare');
		const session = identity(input.session_id, /^vs_[a-f0-9]{12}$/, 'prepared test session');
		return request('PUT', path, { session_id: session, webhook_replay: connectionBinding(input, workflow) });
	}
	if (operation === 'readReplayJob') {
		const job = identity(input.job_id, /^[a-f0-9]{32}$/, 'job ID');
		const result = await request('GET', 'jobs/' + job);
		return { ...result, job_id: job };
	}
	if (operation === 'planWorkflowReplay') {
		if (!invariant.trim() || Buffer.byteLength(invariant) > 1200) {
			throw new RehearsalError('Enter one invariant up to 1,200 bytes');
		}
		const workflow = identity(input.workflow_id, /^[a-zA-Z0-9_-]{1,100}$/, 'selected n8n workflow');
		return request('POST', 'n8n/workflows/' + workflow + '/plan', { invariant });
	}
	const session = identity(input.session_id, /^[a-zA-Z0-9_-]{1,100}$/, 'test workflow session');
	if (operation === 'configureReplay') {
		if (!reviewedVersion || (input.contract_digest && input.contract_digest !== reviewedVersion)) {
			throw new RehearsalError('Review and approve the proposed check before configuring it');
		}
		const digest = identity(reviewedVersion, /^[a-f0-9]{64}$/, 'reviewed contract digest');
		const configured = await request('POST', 'validate_integration', { session_id: session,
			suite: 'application_workflow_v1', approved_contract_digest: digest,
			...(input.application_config === undefined ? {} : { application_config: record(input.application_config) }) });
		return { ...configured, contract_digest: digest };
	}
	if (operation === 'runReplay') {
		const run = identity(input.run_id, /^vr_[a-f0-9]{32}$/, 'configured run ID');
		const readiness = await request('POST', 'validate_integration', { session_id: session, run_id: run, preflight: true });
		if (readiness.ready !== true) return { ...readiness, session_id: session, run_id: run };
		const started = await request('POST', 'validate_integration', { session_id: session, run_id: run,
			execute: true, async_job: true });
		return { ...started, session_id: session, run_id: run };
	}
	throw new RehearsalError('Unsupported FetchSandbox operation');
}
