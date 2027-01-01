// Made-up data for looking at the dashboard without a database, Meta or Telegram. Nothing here is a real
// person, company or post, and nothing is sent: approvals and replies only change this copy in memory.
const M = 60_000; const H = 60 * M; const D = 24 * H;
const poster = (bg, a, b) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350"><rect width="1080" height="1350" fill="${bg}"/><text x="80" y="520" font-family="sans-serif" font-size="110" font-weight="800" fill="#fff">${a}</text><text x="80" y="660" font-family="sans-serif" font-size="70" fill="#F0913A">${b}</text></svg>`)}`;

export function sampleDeps({ now = Date.now(), tz = 480, wait = 0 } = {}) {
  const ago = (x) => new Date(now - x);
  const at = (days, hour) => { const t = new Date(now + tz * M); t.setUTCHours(hour, 0, 0, 0); return new Date(t.getTime() - tz * M + days * D); };
  const pages = [{ id: '103', name: 'Chipmo' }, { id: '131', name: 'Entry Accounting' }];
  const brand = (p) => (p === '103' ? 'chipmo' : 'entry');
  const convs = [[41, '103', 'human', 4 * M, 'Баярлалаа, маргааш 11 цагт уулзъя'], [40, '103', 'bot', 12 * M, 'Эхлэл багцад гар уншигч, 2,500 шошго багтана.'], [39, '131', 'bot', 38 * M, 'Гэрээний загвараа явуулчихлаа'],
    [37, '103', 'bot', 3 * H, 'Демо үзүүлэх өдрөө хэлээрэй.'], [33, '103', 'human', 5.3 * H, 'Хүнтэй ярьж болох уу? 3 салбартай'], [28, '103', 'human', 21 * H, 'Шошго чинь уншигдахгүй байна, яах вэ?'], [22, '131', 'human', 30 * H, 'Гэрээгээ яаж сунгах вэ?']]
    .map(([id, page_id, status, a, last_message]) => ({ id, page_id, page_name: pages.find((x) => x.id === page_id).name, psid: String(id * 7919), brand: brand(page_id), status, paused_until: status === 'human' ? new Date(now - a + D) : null, updated_at: ago(a), last_message }));
  const age = { 41: 4 * M, 40: 12 * M, 39: 38 * M, 37: 3 * H, 33: 5.3 * H, 28: 21 * H, 22: 30 * H };
  const leads = [['А. Болд', '5550 0101', 'Жишээ Хувцас ХХК', '3 салбарт тооллогын систем, сар бүр тоолдог', 'new', null, '', 5 * H, 33], ['Б. Сараа', '5550 0102', 'Жишээ Архив', 'Архивын хавтас хайлт', 'contacted', null, 'Ирэх долоо хоногт залгана', 4 * D, 37], ['Г. Тэмүүлэн', '5550 0103', 'Дээж Агуулах', 'Агуулахын орц гарц', 'quoted', 10570000, '', 6 * D, 40], ['Ж. Оргил', '5550 0105', 'Жишээ Сургууль', 'Хөрөнгийн тооллого', 'won', 3050000, '', 20 * D, 39]]
    .map(([name, phone, company, need, status, value_mnt, note, a, conversation_id], i) => ({ id: 4 - i, page_id: '103', psid: String(conversation_id * 7919), brand: 'chipmo', name, phone, company, need, status, value_mnt, note, created_at: ago(a), updated_at: ago(a), conversation_id }));
  const events = [['unknown', 'Танай уншигч Oracle-тэй холбогдох уу?', 3 * H, 37], ['handoff', 'Шошго чинь уншигдахгүй байна, яах вэ?', 21 * H, 28], ['handoff', 'Хүнтэй ярьж болох уу? 3 салбартай', 5.3 * H, 33], ['unknown', 'Лизингээр авч болох уу?', 26 * H, 37], ['handoff', 'Гэрээгээ яаж сунгах вэ?', 30 * H, 22]]
    .map(([kind, question, a, conversation_id], i) => ({ id: i + 1, kind, question, detail: kind === 'unknown' ? 'Мэдлэгт энэ тухай алга' : '', created_at: ago(a), conversation_id, page_name: 'Chipmo', brand: 'chipmo', resolved_at: null }));
  let n = 30;
  const draft = (page_id, caption, img, when, critic, extra = {}) => ({ id: ++n, page_id, brand: brand(page_id), caption, image_urls: img ? [img] : [], video_url: null, schedule_at: when, idea: 'Жишээ санаа. Зорилго: DEMO лид.', critic, status: 'pending', decided_by: null, decided_at: null, note: null, result: null, error: null, created_at: ago(8 * H), updated_at: ago(8 * H), ...extra });
  const rows = [
    draft('103', 'Шинэ бараа ирэхээр хамгийн түрүүнд юу хийдэг вэ?\n\nТоолох, шошголох, бүртгэх гурвыг нэг дор хийчих.\n\n#Chipmo', poster('#14223B', 'Шинэ бараа', '3 алхам'), at(1, 20), { score: 8, notes: 'Хүн байхгүй постер. Шинэ тоо, үнэ байхгүй.' }),
    draft('103', 'Өглөө 18 бараа байсан, орой 17 болчихож. Аль нь алга вэ?', poster('#8A3B2E', 'Нэг бараа', 'алга'), at(2, 20), { score: 8, notes: 'АНХААР: зурган дээрх барааны тоог бүрэн тоолж амжаагүй, батлахаасаа өмнө хараарай.' }),
    draft('131', 'Оны эцсийн хаалтаа 4 алхмаар хөнгөлөөрэй.', poster('#25506B', 'Оны хаалт', '4 алхам'), at(3, 20), { score: 8, notes: 'Баримт мэдлэгийн сантай таарна.' }),
    draft('103', 'Танай бараан дээр 30 минут ажиллуулж үзүүлье.', poster('#2F6E55', '30 минут', 'DEMO'), null, { score: 7, notes: '' }),
    draft('103', 'Өнөөдөр хэдэн цамц зарагдсан бэ?', poster('#3B2E5A', 'Борлуулалт', 'нэг дороос'), at(-1, 20), { score: 7, notes: 'Доод хэсэгт сул зайтай.' }),
    draft('103', 'Тооллого дууслаа.', poster('#14223B', 'Дууслаа', '12 минут'), at(0, 23), { score: 9, notes: '' }, { status: 'published', decided_by: 'Эзэмшигч', decided_at: ago(D), result: { post_id: '103_1', scheduled: true } }),
    draft('103', 'Өмнөх долоо хоногийн пост', poster('#6B4A1E', 'Кейс', '5 салбар'), at(-4, 20), { score: 9, notes: '' }, { status: 'published', decided_by: 'Эзэмшигч', decided_at: ago(5 * D), result: { post_id: '103_2' } }),
    draft('103', 'Буцаасан жишээ', poster('#555', 'Буцаасан', ''), at(1, 12), { score: 7, notes: '' }, { status: 'rejected', decided_by: 'Эзэмшигч', decided_at: ago(D), note: 'Зураг таарахгүй' }),
  ];
  const calls = [];
  const find = (id) => rows.find((r) => r.id === id);
  const drafts = {
    async countPending() { return rows.filter((d) => d.status === 'pending').length; },
    async list({ status = null, limit = 50 } = {}) { return rows.filter((d) => !status || d.status === status).slice(0, limit); },
    async get(id) { return find(id) || null; },
  };
  const approvals = {
    async approve(id, v) { const d = find(id); if (d?.status !== 'pending') throw new Error('Энэ пост аль хэдийн шийдэгдсэн байна.'); if (v.scheduleAt && v.scheduleAt - Date.now() < 10 * M) throw new Error('Нийтлэх цаг одооноос дор хаяж 10 минутын дараа байх ёстой.'); calls.push(['approve', id, v]); Object.assign(d, { status: 'published', caption: v.caption, schedule_at: v.scheduleAt, decided_by: v.by, decided_at: new Date(), result: { post_id: `${d.page_id}_${id}`, scheduled: !!v.scheduleAt } }); return d; },
    async reject(id, v) { const d = find(id); if (d?.status !== 'pending') throw new Error('Энэ пост аль хэдийн шийдэгдсэн байна.'); calls.push(['reject', id, v]); Object.assign(d, { status: 'rejected', note: v.note, decided_by: v.by, decided_at: new Date() }); return true; },
  };
  const st = (agent, status, task, a, progress = null) => ({ agent, status, task, note: null, progress, draft_id: null, updated_at: ago(a) });
  const desk = [st('manager', 'waiting', 'Өглөөний тайлан илгээсэн', 2 * H), st('strategist', 'done', 'Долоо хоногийн 5 санаа', 8 * H), st('copywriter', 'working', '6 дахь постын текст', 5 * M, 40), st('designer', 'working', '6 дахь постын загвар', 9 * M, 60), st('composer', 'done', '5 постер эвлүүлсэн', 8 * H, 100), st('critic', 'done', '5 пост шалгасан', 8 * H), st('video', 'done', 'Reel бэлэн', 9 * D), st('sales', 'done', '3 нээлттэй лид дүгнэсэн', 2 * H), st('kb', 'idle', null, 4 * D)];
  const suggestions = [{ id: 1, agent: 'sales', ref: 'lead:3', title: 'Г. Тэмүүлэн, Дээж Агуулах: үнийн санал өгсөн, 6 хоног', body: 'Messenger-ийн 24 цаг хаагдсан. Утсаар залгах: 5550 0103', created_at: ago(2 * H) }, { id: 2, agent: 'kb', ref: 'q:chipmo:лизингээр авч болох уу', title: 'chipmo: Лизингээр авч болох уу? (1 удаа)', body: '## Төлбөрийн нөхцөл\nЛизинг: [ЛИЛ БӨГЛӨНӨ]', created_at: ago(3 * D) }];
  suggestions.push({ id: 3, agent: 'copywriter', kind: 'improve', ref: 'improve:copywriter', title: 'Долоо хоногт хоёр постыг DEMO-гоос өөр уриалгаар төгсгө.', body: 'Сүүлийн 8 постын 6 нь «DEMO гээд бичээрэй» гэж төгссөн.', status: 'pending', created_at: ago(2 * H) });
  const studies = [
    { id: 2, agent: 'copywriter', status: 'done', topic: 'Уриалга хэт давтагдаж байна', finding: 'Сүүлийн 8 постын 6 нь «DEMO гээд бичээрэй» гэж төгссөн.', to_agent: 'strategist', created_at: ago(2 * H), finished_at: ago(2 * H) },
    { id: 1, agent: 'video', status: 'done', topic: 'Reel-ийн оноо', finding: 'Хуучин дуу ашигласан 2 reel 7/10 авсан, шинэ нь 8/10.', to_agent: 'copywriter', created_at: ago(20 * H), finished_at: ago(20 * H) },
  ];
  const settings = new Map();
  const users = [{ id: 1, username: 'jishee', name: 'Жишээ Ажилтан', role: 'staff', active: true, pending: false, last_login_at: ago(D), created_at: ago(9 * D) }, { id: 2, username: 'fb_1', name: 'Дээж Хүсэлт', role: 'staff', active: false, pending: true, fb_id: '1', created_at: ago(H) }];
  const day = (i) => new Date(now + tz * M - i * D).toISOString().slice(0, 10);
  const store = {
    async stats(a) { return { user_messages: 34, bot_messages: 31, staff_messages: 6, ai_calls: 33, leads: 2, active_conversations: 9, human_conversations: convs.filter((c) => c.status === 'human').length, a }; },
    async daily() { return [...Array(14)].map((_, i) => ({ day: day(i), user_messages: 20 + ((i * 13) % 23), bot_messages: 18 + ((i * 11) % 21), ai_calls: 20 })); },
    async dailyUsage() { return [...Array(14)].map((_, i) => ({ day: day(i), model: 'claude-haiku-5-5', input_tokens: 90000 + i * 9000, output_tokens: 6000 })); },
    async usageByModel() { return [{ model: 'claude-haiku-5-5', calls: 33, input_tokens: 120000, output_tokens: 7000 }]; },
    async listConversations({ pageId, status, limit = 50 } = {}) { return convs.filter((c) => (!pageId || c.page_id === pageId) && (!status || c.status === status)).slice(0, limit); },
    async getConversation(id) { return convs.find((c) => c.id === id) || null; },
    async recentMessages(id) { const c = convs.find((x) => x.id === id); return c ? [{ role: 'user', text: 'Сайн байна уу. Танайхаас авсан шошго шинэ уншигч дээр уншигдахгүй байна', created_at: ago(age[id] + 10 * M) }, { role: 'assistant', text: 'Сайн байна уу! Ямар загварын уншигч ашиглаж байна вэ?', created_at: ago(age[id] + 9 * M) }, { role: 'user', text: c.last_message, created_at: ago(age[id]) }] : []; },
    async lastUserMessageAt(id) { return ago(age[id] ?? D); },
    async listEvents({ kinds, resolved = false, limit = 100 }) { return events.filter((e) => kinds.includes(e.kind) && !!e.resolved_at === resolved).slice(0, limit); },
    async getEvent(id) { return events.find((e) => e.id === id) || null; },
    async resolveEvent(id) { const e = events.find((x) => x.id === id && !x.resolved_at); if (e) e.resolved_at = new Date(); return !!e; },
    async reopenEvent(id) { const e = events.find((x) => x.id === id && x.resolved_at); if (e) e.resolved_at = null; return !!e; },
    async handoffAnswers() { return [{ conversation_id: 22, asked: ago(30 * H), answered: null }, { conversation_id: 28, asked: ago(21 * H), answered: null }, { conversation_id: 33, asked: ago(5.3 * H), answered: null }, { conversation_id: 41, asked: ago(3 * H), answered: ago(2.6 * H) }]; },
    async listLeads({ brand: b, status } = {}) { return leads.filter((l) => (!b || l.brand === b) && (!status || l.status === status)); },
    async leadFunnel() { const m = {}; for (const l of leads) { m[l.status] ??= { status: l.status, n: 0, value: 0 }; m[l.status].n++; m[l.status].value += l.value_mnt || 0; } return Object.values(m); },
    async updateLead() { return true; },
    async addMessage() {}, async setStatus() {}, async deleteUserData() { return { messages: 3, leads: 1 }; },
    async listUsers() { return users; }, async getUser(id) { return users.find((u) => u.id === id) || null; }, async getUserForLogin() { return null; },
    async decideUser(id, v) { calls.push(['user', id, v]); const u = users.find((x) => x.id === id && x.pending); if (!u) return false; u.pending = false; u.active = v.approve; return true; },
    async updateUser() { return true; }, async createUser() { return { id: 9 }; }, async touchLogin() {},
    async audit(e) { calls.push(['audit', e.action, e.target, e.detail]); },
    async listAudit() { return [['login', null, null], ['draft_approve', 'post 36', `scheduled ${day(0)} 23:00`], ['reply', 'chat 41', 'Сайн байна уу, маргааш 11 цагт уулзъя']].map(([action, target, detail], i) => ({ id: i, user_name: 'Эзэмшигч', action, target, detail, created_at: ago(i * H) })); },
    async getSetting(k) { return settings.get(k) ?? null; }, async setSetting(k, v) { settings.set(k, v); },
    async listFiles() { return [{ id: 1, name: 'jishee-katalog-2027-uran-nariin-urt-nertei-fail.pdf', mime: 'application/pdf', kind: 'file', size: 2048000, created_by: 'Эзэмшигч', created_at: ago(D) }]; }, async getFile() { return null; },
  };
  const messenger = {
    async diagnose() { return { subscribed_apps: [{ name: 'pages-mcp', fields: ['messages', 'messaging_postbacks', 'feed'] }], messenger_profile: { ice_breakers: [{ call_to_actions: [{ question: 'Үнийн санал авах' }, { question: 'Демо үзэх боломжтой юу?' }] }] } }; },
    async recentThreads() { return [{ updated_time: ago(H).toISOString(), psid: '1', name: 'Дээж Хэрэглэгч', owner_app_id: '999' }, { updated_time: ago(2 * H).toISOString(), psid: '2', name: 'Жишээ Хүн', owner_app_id: '111' }]; },
    async sendText(...a) { calls.push(['send', ...a]); }, async subscribePage() {}, async setIceBreakers() {}, async takeThreadControl() {},
  };
  // The chat: made-up answers, and a reel that is "ready" eight seconds after it is asked for.
  const talks = [{ id: 1, agent: 'video', role: 'owner', text: 'Сүүлийн reel яаж явсан бэ?', draft_id: null, seen_at: null, created_at: ago(20 * H) }, { id: 2, agent: 'video', role: 'agent', text: 'Оньсогын reel 390 үзэлт авсан. Эхний секундэд асуулт тавьсан нь ажилласан байх гэж бодож байна.', draft_id: null, seen_at: ago(20 * H), created_at: ago(20 * H) }, { id: 3, agent: 'video', role: 'agent', text: 'Reel #32 бэлэн, Critic 8/10 өгсөн. Таны зөвшөөрлийг хүлээж байна.', draft_id: 32, seen_at: null, created_at: ago(H) }];
  const jobs = [{ id: 1, agent: 'strategist', kind: 'note', brand: null, text: 'Ирэх долоо хоногт архивын тухай хоёр пост', asked_in: 'strategist', status: 'open', created_at: ago(3 * H) }];
  const chatStore = {
    async list(agent) { return talks.filter((m) => m.agent === agent); },
    async add(m) { const x = { id: talks.length + 1, draft_id: m.draftId ?? null, seen_at: null, created_at: new Date(), ...m }; talks.push(x); return x; },
    async seen(agent) { for (const m of talks) if (m.agent === agent && m.role === 'agent') m.seen_at ||= new Date(); },
    async unseen() { const o = {}; for (const m of talks) if (m.role === 'agent' && !m.seen_at) o[m.agent] = (o[m.agent] || 0) + 1; return o; },
  };
  const tasks = { async list({ open = false } = {}) { return jobs.filter((x) => !open || ['open', 'working'].includes(x.status)); }, async cancel(id) { const x = jobs.find((j) => j.id === id && j.status === 'open'); if (x) x.status = 'cancelled'; return !!x; } };
  async function chat(agent, text) {
    await new Promise((ok) => { setTimeout(ok, wait); });
    await chatStore.add({ agent, role: 'owner', text });
    const started = [];
    if (/ reel хий/.test(text)) {
      const x = { id: jobs.length + 1, agent: 'video', kind: 'reel', brand: 'chipmo', text, asked_in: agent, status: 'working', created_at: new Date() }; jobs.unshift(x); started.push(x);
      setTimeout(() => { x.status = 'done'; chatStore.add({ agent, role: 'agent', text: 'Reel бэлэн, Critic 8/10 өгсөн. Таны зөвшөөрлийг хүлээж байна.', draftId: 32 }); }, 8000).unref?.();
    }
    const reply = started.length ? 'За, эхэллээ. Зохиолыг нь Copywriter бичиж байна, бэлэн болмогц энд бичнэ.' : 'Жишээ хариулт: энэ хуудас зохиомол өгөгдөлтэй.';
    await chatStore.add({ agent, role: 'agent', text: reply }); calls.push(['chat', agent, text]);
    return { reply, started };
  }
  return {
    calls, rows, talks, jobs,
    deps: {
      secret: 'sample-only', sessionKey: 'k'.repeat(32), store, messenger, appId: '111', tzOffsetMinutes: tz, dailyCostUsd: 5, listPages: async () => pages,
      brandForPage: (id) => (id === '103' ? { priceOffer: true } : null), fbLogin: { appId: '111', graphVersion: 'v24.0' },
      notify: { async diagnose() { return { configured: true, bot: '@sample', chatId: '-100', chat: { title: 'Жишээ групп', type: 'group' } }; }, lastResult: () => ({ ok: true, at: ago(H) }), async send(text) { calls.push(['telegram', text]); return true; } },
      agency: {
        drafts, approvals,
        office: { async list() { return desk; }, async log(limit, agent) { return desk.filter((d) => !agent || d.agent === agent).map((d) => ({ ...d, created_at: d.updated_at })); }, async doneCounts() { return { strategist: { week: 3, month: 9, last_done_at: ago(8 * H) }, composer: { week: 4, month: 12, last_done_at: ago(8 * H) } }; } },
        ops: {
          async countSuggestions() { return suggestions.filter((s) => (s.status || 'pending') === 'pending').length; }, async listSuggestions({ agent = null, status = 'pending' } = {}) { return suggestions.filter((s) => (!agent || s.agent === agent) && (!status || (s.status || 'pending') === status)); },
          async decide(id, { status }) { const s = suggestions.find((x) => x.id === id && (x.status || 'pending') === 'pending'); if (s) s.status = status; return !!s; },
          async withdraw(id) { const s = suggestions.find((x) => x.id === id && x.status === 'done' && x.kind === 'improve'); if (s) s.status = 'dismissed'; return !!s; },
          async latestReports({ agent }) { return agent === 'analyst' ? [{ id: 1, agent, created_at: ago(D), text: 'Жишээ тайлан', data: { pages: [{ page: 'Chipmo', best: [{ id: '103_2', text: 'Өмнөх долоо хоногийн пост', engagement: 41, views: 630 }, { id: '103_8', text: 'Оньсого', engagement: 22, views: 390 }, { id: '103_9', text: 'Кейс', engagement: 9, views: 240 }] }] } }] : []; },
        },
        runOps: {},
        talk: { async list() { return [{ id: 1, from_agent: 'critic', to_agent: 'composer', text: '#32: барааны тоог зурагтай тулгаад дахин өгөөрэй', draft_id: 32, created_at: ago(7 * H) }]; } },
        chat, chatStore, tasks,
        studyStore: { async list() { return studies; } },
        async study(agent) { const x = { id: studies.length + 1, agent, status: 'done', topic: 'Жишээ судалгаа', finding: 'Сүүлийн 5 постын 3 нь ижил уриалгаар төгссөн.', to_agent: 'strategist', created_at: new Date(), finished_at: new Date() }; studies.unshift(x); suggestions.push({ id: 50 + studies.length, agent, kind: 'improve', ref: `improve:${agent}`, title: 'Дараагийн постод өөр уриалга турш.', body: x.finding, status: 'pending', created_at: new Date() }); calls.push(['study', agent]); return { ...x, proposal: 'x' }; },
        async scheduled(id) { return id === '103' ? [{ id: '103_77', message: 'Business Suite-ээс товлосон пост', scheduled_publish_time: at(4, 12) / 1000 }] : []; },
      },
    },
  };
}
