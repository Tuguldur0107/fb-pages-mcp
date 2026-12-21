// The agency "office": every agent's latest status (working | done | waiting | idle), shown on
// /admin/office. Agents report through the agent_status MCP tool as they move through the pipeline.

// [key, name, what they do, phase]. Phase 1 is the poster team; later phases show as "coming".
export const AGENTS = [
  ['manager', 'Менежер', 'Багийг уялдуулж, өглөөний тайлан, батлах жагсаалт гаргана', 5],
  ['strategist', 'Санаачлагч', 'Долоо хоногийн контентын санаа, шийдэл', 1],
  ['copywriter', 'Копирайтер', 'Caption, постер дээрх текст', 1],
  ['designer', 'Дизайнер', 'Загвар, хэмжээ, зурагны санаа', 1],
  ['composer', 'Постер эвлүүлэгч', 'Зураг үүсгэж, постер болгож эвлүүлнэ', 1],
  ['critic', 'Шүүмжлэгч', 'Брэнд, баримт, монгол дүр, чанарыг шалгана', 1],
  ['video', 'Бичлэг эвлүүлэгч', 'Reel-ийн видео, монгол дуу хоолой, хадмал', 2],
  ['support', 'Харилцагчийн туслах', 'Messenger чат, коммент', 0],
  ['sales', 'Борлуулалт', 'Лидийн оноо, дагах сануулга', 3],
  ['analyst', 'Анализч', 'Постын үр дүн, долоо хоногийн тайлан', 4],
  ['kb', 'Мэдлэгийн сангийн хянагч', 'Ботын хариулж чадаагүй асуултаас мэдлэг нэмнэ', 5],
].map(([key, name, role, phase]) => ({ key, name, role, phase }));
// Phases up to this one are built; later agents show as "coming" until they report.
export const ACTIVE_PHASE = 2;
export const AGENT_KEYS = AGENTS.map((a) => a.key);
export const AGENT_STATUSES = { working: 'Ажиллаж байна', done: 'Дууссан', waiting: 'Хүлээгдэж байна', idle: 'Сул' };

// How long the per-agent history is kept.
export const LOG_DAYS = 90;

export function createOfficeStore(pool) {
  return {
    async setStatus(agent, { status, task = null, note = null, progress = null, draftId = null }) {
      await pool.query(
        `INSERT INTO agency_agents (agent, status, task, note, progress, draft_id, updated_at) VALUES ($1,$2,$3,$4,$5,$6,now())
         ON CONFLICT (agent) DO UPDATE SET status=EXCLUDED.status, task=EXCLUDED.task, note=EXCLUDED.note,
           progress=EXCLUDED.progress, draft_id=EXCLUDED.draft_id, updated_at=now()`,
        [agent, status, task, note, progress, draftId],
      );
      await pool.query(`INSERT INTO agency_log (agent, status, task, note, draft_id) VALUES ($1,$2,$3,$4,$5)`, [agent, status, task, note, draftId]);
      await pool.query(`DELETE FROM agency_log WHERE created_at < now() - interval '${LOG_DAYS} days'`);
    },
    async list() {
      const { rows } = await pool.query(`SELECT agent, status, task, note, progress, draft_id::int AS draft_id, updated_at FROM agency_agents`);
      return rows;
    },
    // Latest status changes, all agents or one.
    async log(limit = 30, agent = null) {
      const { rows } = await pool.query(
        `SELECT agent, status, task, note, draft_id::int AS draft_id, created_at FROM agency_log
          WHERE ($2::text IS NULL OR agent = $2) ORDER BY id DESC LIMIT $1`,
        [limit, agent],
      );
      return rows;
    },
    // Finished steps per agent: { agent: { week, month, last_done_at } }.
    async doneCounts() {
      const { rows } = await pool.query(
        `SELECT agent, count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS week,
                count(*)::int AS month, max(created_at) AS last_done_at
           FROM agency_log WHERE status = 'done' AND created_at > now() - interval '30 days' GROUP BY agent`,
      );
      return Object.fromEntries(rows.map((x) => [x.agent, { week: x.week, month: x.month, last_done_at: x.last_done_at }]));
    },
  };
}
