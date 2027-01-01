// Meta Marketing API: only the calls that one boost of one Page post needs. Nothing here decides anything;
// src/agency/boosts.js does, and only the owner's press in the dashboard reaches create() and activate().
//
// Everything of a boost is made inside a paused campaign. Delivery, and so spending, starts with one call:
// activate(). Until then a half-made boost cannot cost anything.
import { GraphError } from './graph.js';
import { config } from './config.js';

const TIMEOUT_MS = 25_000;

// Ads need their own login: permissions the Page login does not ask for, so that login keeps working unchanged.
export const ADS_SCOPES = ['ads_management', 'ads_read', 'pages_manage_ads', 'pages_show_list', 'pages_read_engagement', 'business_management'];

export const GOALS = {
  messages: {
    adset: (pageId) => ({ optimization_goal: 'CONVERSATIONS', destination_type: 'MESSENGER', promoted_object: { page_id: pageId } }),
    creative: { call_to_action: { type: 'MESSAGE_PAGE', value: { app_destination: 'MESSENGER' } } },
  },
};

const CHAT_ACTION = 'onsite_conversion.messaging_conversation_started_7d';

export function createAds({ version = config.adsGraphVersion, fetchImpl = (...a) => fetch(...a) } = {}) {
  async function call(method, path, token, params = {}) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) q.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    // The token travels in a header, so no address with it can end up in a log or an error text.
    const res = await fetchImpl(`https://graph.facebook.com/${version}/${path}${method === 'GET' && q.size ? `?${q}` : ''}`, {
      method, headers: { Authorization: `Bearer ${token}` }, ...(method === 'POST' ? { body: q } : {}), signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new GraphError(data.error, res.status);
    return data;
  }
  const act = (id) => `act_${String(id).replace(/^act_/, '')}`;

  return {
    async permissions(token) {
      return ((await call('GET', 'me/permissions', token)).data || []).filter((p) => p.status === 'granted').map((p) => p.permission);
    },
    async accounts(token) {
      return ((await call('GET', 'me/adaccounts', token, { fields: 'account_id,name,currency,account_status', limit: 50 })).data || [])
        .map((a) => ({ id: a.account_id, name: a.name || a.account_id, currency: a.currency, status: a.account_status }));
    },
    async account(token, id) {
      const a = await call('GET', act(id), token, { fields: 'account_id,name,currency,account_status' });
      return { id: a.account_id, name: a.name || a.account_id, currency: a.currency, status: a.account_status };
    },
    /** Meta checks the request and makes nothing (validate_only). Throws what Meta answers when it would refuse. */
    async tryOut(token, id) {
      await call('POST', `${act(id)}/campaigns`, token, { name: 'Оффис: холболтын шалгалт', objective: 'OUTCOME_ENGAGEMENT', status: 'PAUSED', special_ad_categories: [], is_adset_budget_sharing_enabled: false, execution_options: ['validate_only'] });
    },
    /**
     * Makes the whole boost inside a paused campaign. onCampaign(id) is awaited as soon as the campaign exists,
     * so that a crash later can still find it. Spends nothing.
     * The budget is a lifetime budget with an end: the one kind Meta does not charge more than.
     */
    async create(token, b, onCampaign = async () => {}) {
      const a = act(b.account); const name = `Оффис бүүст #${b.id}`; const goal = GOALS[b.goal];
      const campaign = await call('POST', `${a}/campaigns`, token, { name, objective: 'OUTCOME_ENGAGEMENT', status: 'PAUSED', special_ad_categories: [], is_adset_budget_sharing_enabled: false });
      await onCampaign(campaign.id);
      const adset = await call('POST', `${a}/adsets`, token, {
        name, campaign_id: campaign.id, status: 'ACTIVE', lifetime_budget: b.budgetCents, end_time: Math.floor(b.endAt / 1000),
        billing_event: 'IMPRESSIONS', bid_strategy: 'LOWEST_COST_WITHOUT_CAP', ...goal.adset(b.pageId),
        // advantage_audience 0: Meta keeps to this audience instead of widening it.
        targeting: { geo_locations: { countries: [b.country] }, age_min: b.ageMin, age_max: b.ageMax, targeting_automation: { advantage_audience: 0 } },
      });
      const creative = await call('POST', `${a}/adcreatives`, token, { name, object_story_id: b.postId, ...goal.creative });
      const ad = await call('POST', `${a}/ads`, token, { name, adset_id: adset.id, creative: { creative_id: creative.id }, status: 'ACTIVE' });
      return { campaignId: campaign.id, adsetId: adset.id, adId: ad.id };
    },
    async activate(token, campaignId) { await call('POST', campaignId, token, { status: 'ACTIVE' }); },
    async pause(token, campaignId) { await call('POST', campaignId, token, { status: 'PAUSED' }); },
    async remove(token, campaignId) { await call('POST', campaignId, token, { status: 'DELETED' }); },
    /** ACTIVE | PAUSED | DELETED | ARCHIVED: what the campaign was told to do. */
    async campaignStatus(token, campaignId) { return (await call('GET', campaignId, token, { fields: 'status' })).status; },
    /** What it has spent and brought, and what Meta says about showing it. */
    async results(token, { campaignId, adId }) {
      const [ins, ad] = await Promise.all([
        call('GET', `${campaignId}/insights`, token, { fields: 'spend,reach,actions', date_preset: 'maximum' }),
        adId ? call('GET', adId, token, { fields: 'effective_status' }).catch(() => ({})) : {},
      ]);
      const r = ins.data?.[0] || {};
      return { spendCents: Math.round(Number(r.spend || 0) * 100), reach: Number(r.reach || 0), chats: Number(r.actions?.find((x) => x.action_type === CHAT_ACTION)?.value || 0), delivery: ad.effective_status || null };
    },
  };
}
