import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, INodeProperties, Icon } from 'n8n-workflow';

export class FetchSandboxApi implements ICredentialType {
	name = 'fetchSandboxApi';
	displayName = 'FetchSandbox API';
	icon: Icon = {
		light: 'file:../nodes/FetchSandbox/fetchsandbox.svg',
		dark: 'file:../nodes/FetchSandbox/fetchsandbox.svg',
	};
	documentationUrl = 'https://fetchsandbox.com/mcp';
	properties: INodeProperties[] = [{
		displayName: 'API Key', name: 'apiKey', type: 'string', typeOptions: { password: true }, default: '', required: true,
	}];
	authenticate: IAuthenticateGeneric = {
		type: 'generic', properties: { headers: { Authorization: '=Bearer {{$credentials.apiKey}}' } },
	};
	test: ICredentialTestRequest = { request: {
		baseURL: 'https://fetchsandbox.com', url: '/api/mcp/connection', method: 'GET',
	} };
}
