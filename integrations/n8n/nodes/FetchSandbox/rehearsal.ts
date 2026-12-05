import type { IDataObject, IHttpRequestOptions } from 'n8n-workflow';
import { advanceLeadIntake } from './leadIntakeMachine';

const origin = 'https://fetchsandbox.com';
const endpoint = origin + '/api/demo/n8n/lead-intake';
const template = 'n8n-lead-intake-demo-v1';
const checkIds = new Set(['baseline', 'replay', 'crm_response_loss']);
const checkStatuses = new Set(['held', 'violated', 'unmeasured']);
const verdicts = new Set(['verified', 'failing', 'inconclusive']);
const invalidResponse = 'FetchSandbox returned an unexpected rehearsal response';

type Transport = (options: IHttpRequestOptions) => Promise<unknown>;

export class RehearsalError extends Error {}

function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new RehearsalError(invalidResponse);
	}
	return value as Record<string, unknown>;
}

function expectedString(value: unknown, pattern: RegExp): string {
	if (typeof value !== 'string' || !pattern.test(value)) throw new RehearsalError(invalidResponse);
	return value;
}

function readReceipt(response: Record<string, unknown>): IDataObject {
	const receiptUrl = expectedString(
		response.receipt_url,
		/^https:\/\/fetchsandbox\.com\/runs\/[a-f0-9]+\?flow=vr_[a-f0-9]+$/,
	);
	const verdict = response.verdict;
	if (typeof verdict !== 'string' || !verdicts.has(verdict) || !Array.isArray(response.checks)) {
		throw new RehearsalError(invalidResponse);
	}
	const seen = new Set<string>();
	const checks = response.checks.map((entry) => {
		const { id, status } = object(entry);
		if (
			typeof id !== 'string' ||
			!checkIds.has(id) ||
			seen.has(id) ||
			typeof status !== 'string' ||
			!checkStatuses.has(status)
		) {
			throw new RehearsalError(invalidResponse);
		}
		seen.add(id);
		return { id, status };
	});
	return {
		status: 'recorded',
		receipt_url: receiptUrl,
		verdict,
		checks,
	};
}

export async function runLeadIntakeRehearsal(
	send: Transport,
	cancelSignal?: AbortSignal,
): Promise<IDataObject> {
	const deadline = Date.now() + 145_000;
	async function post(url: string, body: IDataObject, capability?: string) {
		if (cancelSignal?.aborted) throw new RehearsalError('The FetchSandbox rehearsal was cancelled');
		const remaining = deadline - Date.now();
		if (remaining <= 0) throw new RehearsalError('The FetchSandbox rehearsal timed out');
		let raw: unknown;
		try {
			const headers: IDataObject = { 'Content-Type': 'application/json' };
			if (capability) headers.Authorization = 'Bearer ' + capability;
			raw = await send({
				method: 'POST',
				url,
				// Keep an empty poll body as JSON on the wire, just like the workflow export.
				body: JSON.stringify(body),
				headers,
				json: true,
				timeout: Math.min(12_000, remaining),
				abortSignal: cancelSignal,
				maxResponseBodyBytes: 256 * 1024,
				disableFollowRedirect: true,
				returnFullResponse: true,
				ignoreHttpStatusErrors: true,
			});
		} catch {
			// The node converts these safe transport errors into NodeOperationError.
			// eslint-disable-next-line @n8n/community-nodes/require-node-api-error
			if (cancelSignal?.aborted) throw new RehearsalError('The FetchSandbox rehearsal was cancelled');
			// eslint-disable-next-line @n8n/community-nodes/require-node-api-error
			throw new RehearsalError('Could not reach FetchSandbox. Check the connection and run it again');
		}
		const { statusCode, body: result } = object(raw);
		if (statusCode === 429) {
			throw new RehearsalError('The shared FetchSandbox demo is busy. Try again in a few minutes');
		}
		if (statusCode === 404 && capability) {
			throw new RehearsalError('This FetchSandbox rehearsal expired. Start a new run');
		}
		if (statusCode === 409 && capability) {
			throw new RehearsalError('FetchSandbox could not continue this rehearsal. Start a new run');
		}
		if (statusCode !== (capability ? 200 : 202)) {
			const phase = capability ? 'continue' : 'start';
			const status = typeof statusCode === 'number' ? ` (HTTP ${statusCode})` : '';
			throw new RehearsalError(`FetchSandbox could not ${phase} the rehearsal${status}`);
		}
		return object(result);
	}

	const session = await post(endpoint + '/start', { template });
	const run = expectedString(session.run, /^n8ndemo_[a-f0-9]{48}$/);
	const capability = expectedString(session.capability, /^[A-Za-z0-9_-]{43}$/);
	const stepUrl = endpoint + '/step/' + run;
	let payload: IDataObject = {};
	for (let index = 0; index < 75; index++) {
		const response = await post(stepUrl, payload, capability);
		if (response.status === 'recorded') return readReceipt(response);
		if (response.status === 'incomplete') {
			throw new RehearsalError('FetchSandbox stopped before recording a receipt. Start a new run');
		}
		if (response.status === 'action') {
			const turn = expectedString(response.turn, /^[a-f0-9]{32}$/);
			const input = object(response.input) as IDataObject;
			let output: IDataObject;
			try {
				output = advanceLeadIntake(input);
			} catch {
				// Report only the protocol error, since the payload can contain internal state.
				// eslint-disable-next-line @n8n/community-nodes/require-node-api-error
				throw new RehearsalError(invalidResponse);
			}
			payload = { turn, output };
		} else if (response.status === 'waiting') {
			payload = {};
		} else {
			throw new RehearsalError(invalidResponse);
		}
	}
	throw new RehearsalError('The FetchSandbox rehearsal exceeded its step limit');
}
