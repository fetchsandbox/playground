/** Runs in n8n's Code node. State and provider calls use the bounded demo adapter. */
export function advanceLeadIntake(input) {
  if (input.input_denied || input.result?.denied) return { done: true, status: 'forbidden' };
  if (input.input_rejected) return { done: true, status: 'rejected' };

  const context = JSON.parse(JSON.stringify(input.context ?? input));
  const result = input.result;
  if (result?.saved && result.state) context.state = result.state;
  const { lead_id: leadId, state, stage } = context;
  const stop = (status, reason) => ({ done: true, lead_id: leadId, status, reason });
  const request = (kind, fields, next) => ({
    context: { ...context, stage: next },
    request: { kind, ...fields },
  });
  const save = next => request('save', { state }, next);
  const provider = (provider, path, body, next) => request('provider', {
    provider, method: 'POST', path, body,
  }, next);
  const dealName = 'Lead intake ' + leadId;

  if (!stage) return request('claim', {}, 'claimed');

  // Writes may follow only a successful persisted checkpoint, including after a resume.
  if (stage === 'claimed') {
    if (!result?.claimed) return stop(result?.state?.status ?? 'unknown', 'lead_already_claimed');
    context.state = result.state;
    return request('save', { state: context.state }, 'decide');
  }
  if (['decide', 'send_deal', 'send_alert', 'finished', 'held'].includes(stage) && !result?.saved) {
    return stop('unknown', 'checkpoint_not_saved');
  }
  if (stage === 'decide') {
    const deal = state.operations.deal;
    if (deal.status === 'confirmed') {
      if (state.notification?.status === 'confirmed') return stop('confirmed', 'already_confirmed');
      if (['in_flight', 'unknown'].includes(state.notification?.status)) {
        state.status = 'unknown';
        return save('held');
      }
      state.notification = { status: 'in_flight' };
      return save('send_alert');
    }
    if (deal.status === 'pending') {
      deal.status = 'in_flight';
      return save('send_deal');
    }
    return provider('hubspot', '/crm/v3/objects/deals/search', {
      filterGroups: [{ filters: [{ propertyName: 'dealname', operator: 'EQ', value: dealName }] }],
      properties: ['dealname'],
    }, 'deal_read');
  }
  if (stage === 'send_deal') {
    return provider('hubspot', '/crm/v3/objects/deals', {
      properties: { dealname: dealName, pipeline: 'default', dealstage: 'appointmentscheduled' },
    }, 'deal_written');
  }
  if (stage === 'deal_written' && result?.status >= 200 && result.status < 300 && result.body?.id) {
    state.operations.deal = { status: 'confirmed', id: result.body.id };
    return save('decide');
  }
  if (stage === 'deal_written') {
    state.operations.deal.status = 'unknown';
    return save('decide');
  }
  if (stage === 'deal_read') {
    const found = result?.status === 200 ? result.body?.results : null;
    if (found?.length === 1 && found[0].id && found[0].properties?.dealname === dealName) {
      state.operations.deal = { status: 'confirmed', id: found[0].id };
      return save('decide');
    }
    state.status = 'unknown';
    return save('held');
  }
  if (stage === 'send_alert') {
    return provider('slack', '/chat.postMessage', {
      channel: 'C_PILOT', text: 'New test lead ' + leadId + ' (CRM ' + state.operations.deal.id + ')',
    }, 'alert_sent');
  }
  if (stage === 'alert_sent') {
    const accepted = result?.status === 200 && result.body?.ok === true && result.body?.ts;
    state.notification = accepted ? { status: 'confirmed', ts: result.body.ts } : { status: 'unknown' };
    state.status = accepted ? 'confirmed' : 'unknown';
    return save(accepted ? 'finished' : 'held');
  }
  if (stage === 'finished') return stop('confirmed', 'deal_and_alert_saved');
  if (stage === 'held') return stop('unknown', 'effect_unconfirmed');
  throw new Error('Unsupported lead intake step');
}
