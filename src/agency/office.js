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
  ['video', 'Бичлэг эвлүүлэгч', 'Reel-ийн видео, дуу хоолой, хөгжим', 2],
  ['support', 'Харилцагчийн туслах', 'Messenger чат, коммент', 0],
  ['sales', 'Борлуулалт', 'Лидийн оноо, дагах сануулга', 3],
  ['analyst', 'Анализч', 'Постын үр дүн, долоо хоногийн тайлан', 4],
  ['kb', 'Мэдлэгийн сангийн хянагч', 'Ботын хариулж чадаагүй асуултаас мэдлэг нэмнэ', 5],
].map(([key, name, role, phase]) => ({ key, name, role, phase }));
export const AGENT_KEYS = AGENTS.map((a) => a.key);
export const AGENT_STATUSES = { working: 'Ажиллаж байна', done: 'Дууссан', waiting: 'Хүлээгдэж байна', idle: 'Сул' };

export function createOfficeStore(pool) {
  return {
    async setStatus(agent, { status, task = null, note = null, progress = null, draftId = null }) {
      await pool.query(
        `INSERT INTO agency_agents (agent, status, task, note, progress, draft_id, updated_at) VALUES ($1,$2,$3,$4,$5,$6,now())
         ON CONFLICT (agent) DO UPDATE SET status=EXCLUDED.status, task=EXCLUDED.task, note=EXCLUDED.note,
           progress=EXCLUDED.progress, draft_id=EXCLUDED.draft_id, updated_at=now()`,
        [agent, status, task, note, progress, draftId],
      );
      await pool.query(`INSERT INTO agency_log (agent, status, task) VALUES ($1,$2,$3)`, [agent, status, task]);
      await pool.query(`DELETE FROM agency_log WHERE created_at < now() - interval '90 days'`);
    },
    async list() {
      const { rows } = await pool.query(`SELECT agent, status, task, note, progress, draft_id::int AS draft_id, updated_at FROM agency_agents`);
      return rows;
    },
    // Newest first; one agent's history when agent is given.
    async log(limit = 30, agent = null) {
      const { rows } = await pool.query(
        `SELECT agent, status, task, created_at FROM agency_log WHERE ($2::text IS NULL OR agent=$2) ORDER BY id DESC LIMIT $1`,
        [limit, agent],
      );
      return rows;
    },
    // How many steps each agent finished since the given time: { agent: n }.
    async doneCounts(since) {
      const { rows } = await pool.query(
        `SELECT agent, count(*)::int AS n FROM agency_log WHERE status='done' AND created_at >= $1 GROUP BY agent`,
        [since],
      );
      return Object.fromEntries(rows.map((r) => [r.agent, r.n]));
    },
  };
}
