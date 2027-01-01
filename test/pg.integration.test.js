// Runs only with TEST_DATABASE_URL (a throwaway Postgres). Exercises the real SQL: migrations,
// enqueue dedupe, worker claim, handler with the pg store, handoff pause, leads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeMessenger, fakeNotify, scriptedLlm } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;

test('postgres: queue -> worker -> handler -> tables', { skip: !url && 'set TEST_DATABASE_URL to run' }, async () => {
  process.env.DATABASE_URL = url;
  process.env.MCP_SECRET ||= 'test-secret';
  process.env.TOKEN_ENC_KEY ||= '0'.repeat(64);
  const { pool, migrate, upsertPage } = await import('../src/db.js');
  const { createPgStore } = await import('../src/bot/store.js');
  const { startBotWorker } = await import('../src/bot/worker.js');
  const { handleEvent } = await import('../src/bot/handler.js');
  const { brandForPage } = await import('../src/bot/brands.js');
  try {
    await pool.query('DROP TABLE IF EXISTS bot_messages, bot_leads, bot_assets, bot_events, bot_settings, bot_comment_replies, bot_files, admin_users, admin_audit, bot_conversations, jobs, pages CASCADE');
    await migrate();
    await migrate(); // idempotent
    const PAGE = '103941191433888';
    await upsertPage({ id: PAGE, name: 'Chipmo', category: 'x', token: 'page-token' });
    const store = createPgStore(pool);
    const ev = { type: 'message', page_id: PAGE, psid: 'U1', mid: 'm1', text: 'Гомдолтой байна' };
    assert.equal(await store.enqueue(PAGE, ev), true);
    assert.equal(await store.enqueue(PAGE, ev), false, 'same mid is queued once');

    const deps = {
      store, llm: scriptedLlm([{ text: '', actions: [{ name: 'save_lead', input: { need: 'гомдол', phone: '9911' } }, { name: 'handoff_to_human', input: { reason: 'гомдол' } }] }]),
      messenger: fakeMessenger(), notify: fakeNotify(), brandForPage, systemPromptFor: () => 'S', appId: 'APP', assetsDir: '/a',
      pauseHours: 24, maxUserMsgsPerDay: 40, maxAiCallsPerDay: 100, historyTurns: 20,
    };
    const worker = startBotWorker({ pool, process: (e) => handleEvent(e, deps), intervalMs: 60_000 });
    worker.kick();
    for (let i = 0; i < 50; i++) {
      const { rows } = await pool.query(`SELECT status FROM jobs WHERE kind='bot_reply'`);
      if (rows[0]?.status === 'done') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    worker.stop();
    const { rows: jobs } = await pool.query(`SELECT status, error FROM jobs WHERE kind='bot_reply'`);
    assert.equal(jobs[0].status, 'done', jobs[0].error || '');
    const { rows: [conv] } = await pool.query('SELECT status, paused_until FROM bot_conversations');
    assert.equal(conv.status, 'human');
    assert.ok(new Date(conv.paused_until) > new Date(Date.now() + 23 * 3600_000));
    const { rows: msgs } = await pool.query('SELECT role, text, model FROM bot_messages ORDER BY id');
    assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant']);
    assert.equal(msgs[1].model, 'test-model');
    const { rows: leads } = await pool.query('SELECT brand, phone, need FROM bot_leads');
    assert.deepEqual(leads, [{ brand: 'chipmo', phone: '9911', need: 'гомдол' }]);
    // the 60 s publishing scheduler must not pick up bot jobs
    const { listJobs } = await import('../src/scheduler.js');
    assert.equal((await listJobs({})).length, 0);
    // second message while paused is stored but not answered
    const r = await handleEvent({ ...ev, mid: 'm2', text: 'Хэзээ?' }, deps);
    assert.equal(r.skipped, 'paused');
    // dashboard totals run on the real tables
    const st = await store.stats(new Date(Date.now() - 3600_000));
    assert.ok(st.user_messages >= 2 && st.bot_messages >= 1 && st.leads === 1, JSON.stringify(st));
    const daily = await store.daily(7, 480);
    assert.equal(daily.length, 1);
    assert.ok(daily[0].user_messages >= 2);
    const yesterday = await store.stats(new Date(Date.now() - 48 * 3600_000), new Date(Date.now() - 24 * 3600_000));
    assert.equal(yesterday.user_messages, 0);
    assert.equal((await store.dailyUsage(7, 480)).length >= 1, true);
    const evs = await store.listEvents({ kinds: ['handoff'], resolved: false });
    assert.equal(evs.length, 1);
    assert.equal(evs[0].detail, 'гомдол');
    assert.equal(await store.resolveEvent(evs[0].id), true);
    assert.equal((await store.listEvents({ kinds: ['handoff'], resolved: true })).length, 1);
    assert.equal(await store.hasEventSince('handoff', new Date(Date.now() - 3600_000)), true);
    await store.setSetting('auto_reply', { comments: true, images: [1, 2] });
    await store.setSetting('auto_reply', { comments: false, images: [3] });
    assert.deepEqual(await store.getSetting('auto_reply'), { comments: false, images: [3] });
    assert.equal(await store.getSetting('nope'), null);
    const cr = { commentId: 'C1', pageId: '103941191433888', postId: 'P_1', fromId: 'F1', psid: 'PS1' };
    assert.equal(await store.commentReplied(cr), false);
    assert.equal(await store.saveCommentReply(cr), true);
    assert.equal(await store.saveCommentReply(cr), false);
    assert.equal(await store.commentReplied({ ...cr, commentId: 'C2' }), true, 'same person, same post');
    assert.equal(await store.commentReplied({ ...cr, commentId: 'C3', postId: 'P_2' }), false);
    assert.equal(await store.commentReplied({ ...cr, commentId: 'C3', postId: 'P_2', since: new Date(Date.now() - 3600_000) }), true, 'same person, any post, within the window');
    assert.equal(await store.commentReplied({ ...cr, commentId: 'C3', postId: 'P_2', since: new Date(Date.now() + 60_000) }), false, 'outside the window');
    const [lead] = await store.listLeads({});
    assert.equal(lead.status, 'new');
    assert.ok(lead.conversation_id > 0, 'lead links to its chat');
    const open = await store.openLead(PAGE, 'U1');
    assert.deepEqual([open.id, open.need], [lead.id, 'гомдол']);
    await store.extendLead(open.id, { company: 'ABC', need: 'гомдол; DEMO' });
    assert.deepEqual(await store.openLead(PAGE, 'U1'), { id: lead.id, name: null, phone: '9911', company: 'ABC', need: 'гомдол; DEMO' });
    const touched = (await store.listLeads({}))[0].updated_at;
    const sugId = (await pool.query(`INSERT INTO agency_suggestions (agent, kind, ref, title, body) VALUES ('sales','follow_up',$1,'ABC: шинэ, 1 хоног','Сайн байна уу, ABC') RETURNING id`, [`lead:${lead.id}`])).rows[0].id;
    const fixed = await store.correctLead(lead.id, { company: 'Жишээ компани' });
    assert.deepEqual([fixed.company, fixed.phone, fixed.need], ['Жишээ компани', '9911', 'гомдол; DEMO']);
    assert.deepEqual((await store.listLeads({}))[0].updated_at, touched, 'the follow-up clock is not reset');
    const sug = (await pool.query(`SELECT title, body FROM agency_suggestions WHERE id=$1`, [sugId])).rows[0];
    assert.deepEqual(sug, { title: 'Жишээ компани: шинэ, 1 хоног', body: 'Сайн байна уу, Жишээ компани' });
    assert.equal(await store.correctLead(999999, { company: 'X' }), null);
    assert.equal(await store.updateLead(lead.id, { status: 'won', valueMnt: 1250000, note: 'гэрээ' }), true);
    assert.equal(await store.openLead(PAGE, 'U1'), null, 'a won lead is closed');
    assert.deepEqual((await store.leadFunnel()).map((x) => [x.status, x.n, x.value]), [['won', 1, 1250000]]);
    assert.equal((await store.listLeads({ status: 'won' })).length, 1);
    const ha = await store.handoffAnswers(new Date(Date.now() - 3600_000));
    assert.equal(ha.length, 1);
    assert.equal(ha[0].answered, null);
    const u = await store.createUser({ username: 'sukhbat', name: 'Сүхбат', role: 'staff', passwordHash: 'scrypt:a:b' });
    assert.ok(u.id > 0);
    assert.equal(await store.createUser({ username: 'sukhbat', name: 'X', role: 'staff', passwordHash: 'x' }), undefined, 'duplicate username');
    assert.equal((await store.getUserForLogin('SUKHBAT')).password_hash, 'scrypt:a:b');
    assert.equal(await store.updateUser(u.id, { active: false }), true);
    assert.equal((await store.getUser(u.id)).active, false);
    const f1 = await store.addFile({ name: 'a.pdf', mime: 'application/pdf', kind: 'file', size: 6, sha1: 'abc', data: Buffer.from('%PDF-1'), createdBy: 'Lil' });
    assert.equal((await store.addFile({ name: 'b.pdf', mime: 'application/pdf', kind: 'file', size: 6, sha1: 'abc', data: Buffer.from('%PDF-1') })).existed, true);
    assert.deepEqual(Buffer.from((await store.getFile(f1.id)).data), Buffer.from('%PDF-1'));
    assert.equal((await store.listFiles())[0].data, undefined, 'the list does not carry the bytes');
    assert.equal(await store.deleteFile(f1.id), true);
    assert.ok(!(await store.getFile(f1.id)));
    const fr = await store.requestFbUser({ fbId: '9001', name: 'Дөлгөөн' });
    assert.ok(fr.id > 0);
    assert.equal(await store.requestFbUser({ fbId: '9001', name: 'Дөлгөөн' }), undefined, 'one request per Facebook account');
    const pend = await store.getUserByFb('9001');
    assert.ok(pend.pending && !pend.active);
    assert.equal(await store.decideUser(fr.id, { approve: true, role: 'owner' }), true);
    assert.equal(await store.decideUser(fr.id, { approve: false }), false, 'only pending requests');
    const appr = await store.getUserByFb('9001');
    assert.ok(appr.active && !appr.pending && appr.role === 'owner');
    assert.equal((await store.getUserForLogin('fb_9001')).password_hash, null);
    await store.audit({ userId: u.id, userName: 'Сүхбат', action: 'reply', target: 'chat 1', detail: 'hi' });
    assert.equal((await store.listAudit({ userName: 'Сүхбат' }))[0].action, 'reply');
    const usage = await store.usageByModel(new Date(Date.now() - 3600_000));
    assert.ok(usage.length >= 1 && typeof usage[0].input_tokens === 'number' && usage[0].calls >= 1, JSON.stringify(usage));
    // privacy request: delete everything about this customer
    const { rows: [{ id: convId }] } = await pool.query('SELECT id::int AS id FROM bot_conversations');
    const del = await store.deleteUserData(convId);
    assert.equal(del.leads, 1);
    assert.ok(del.messages >= 2);
    for (const t of ['bot_conversations', 'bot_messages', 'bot_leads']) {
      assert.equal(Number((await pool.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n), 0, t);
    }
  } finally {
    await pool.end();
  }
});

test('postgres: boosts start once, and the month holds when two are approved together', { skip: !url && 'set TEST_DATABASE_URL to run' }, async () => {
  process.env.DATABASE_URL = url; process.env.MCP_SECRET ||= 'test-secret'; process.env.TOKEN_ENC_KEY ||= '0'.repeat(64);
  const { migrate } = await import('../src/db.js');
  const { createBoostStore } = await import('../src/agency/boosts.js');
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 5 }); // the first test closes the shared one
  const own = (await import('../src/db.js')).pool;
  try {
    if (!own.ended) await migrate();
    await pool.query('TRUNCATE agency_boosts RESTART IDENTITY');
    const s = createBoostStore(pool, 480);
    const add = (id, cents = 1000) => s.add({ pageId: '103', pageName: 'Chipmo', post: { id, promoteId: id, text: 't', url: null, image: null }, goal: 'messages', by: 'analyst', budgetCents: cents, days: 5, ageMin: 18, ageMax: 65 });
    const a = await add('p1'); const b = await add('p2');
    assert.equal(await add('p1'), null, 'one open proposal per post');
    const now = new Date();
    const claim = (x, over = {}) => s.claim(x.id, { rev: x.rev, budgetCents: x.budget_cents, days: x.days, by: 'o', account: '1', endAt: new Date(now.getTime() + 432e6), monthCents: 1500, now, ...over });
    assert.deepEqual(await claim(a, { rev: 2 }), { row: null }); assert.deepEqual(await claim(a, { budgetCents: 900 }), { row: null });
    const r = await Promise.all([claim(a), claim(a), claim(b), claim(b)]);
    assert.equal(r.filter((x) => x.row).length, 1, 'of four presses at once one starts: same boost once, and the other does not fit the month');
    const on = r.find((x) => x.row).row; const other = on.id === a.id ? b : a;
    assert.equal(await s.monthSum(now), 1000);
    assert.equal(await s.change(on.id, 1, { budgetCents: 500, days: 5, ageMin: 18, ageMax: 65 }), null, 'a started boost cannot be changed');
    assert.equal(await s.set(on.id, { status: 'stopped', spend_cents: 320, stopped_at: now }), true);
    assert.equal(await s.monthSum(now), 320); assert.equal(await s.monthSum(new Date(now.getTime() + 40 * 864e5)), 0, 'a new month starts from zero');
    assert.equal(await s.set(on.id, { status: 'running' }, ['starting']), false);
    const c = await s.change(other.id, 1, { budgetCents: 700, days: 3, ageMin: 25, ageMax: 60 }); assert.deepEqual([c.rev, c.budget_cents, c.age_min], [2, 700, 25]);
    assert.ok((await claim(c)).row); assert.equal((await s.list({ statuses: ['starting'] })).length, 1);
    assert.equal(await s.decline(c.id, 'o'), false);
  } finally { await pool.end(); }
});
