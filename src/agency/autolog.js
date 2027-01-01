// The office board used to move only when a Claude session remembered to call agent_status, so the video
// agent's desk stood still after Dec 21 although reels were still being made. These hooks let the tools
// themselves report the steps they always take. A failure here never breaks the tool.
export function createAutolog(office) {
  const set = (agent, v) => office.setStatus(agent, v).catch((e) => console.error(`[agency/autolog] ${agent}: ${e.message}`));
  return {
    composeStarted: (clips) => set('video', { status: 'working', task: `Reel эвлүүлж байна (${clips} клип)` }),
    composeDone: (url) => set('video', { status: 'done', task: 'Reel-ийн бичлэг бэлэн, шүүмжлэгчид өгнө', note: url }),
    composeFailed: (msg) => set('video', { status: 'idle', task: `Reel эвлүүлэхэд алдаа: ${String(msg).slice(0, 150)}` }),
    submitted: (draft, { reel }) => Promise.all([
      set(reel ? 'video' : 'composer', { status: 'done', task: `${reel ? 'Reel' : 'Постер'} #${draft.id} Зөвшөөрөл хуудсанд илгээсэн`, draftId: draft.id }),
      set('critic', { status: 'done', task: `#${draft.id} шалгасан: ${draft.critic?.score ?? '?'}/10`, draftId: draft.id }),
    ]),
  };
}
