// Draws the office from the JSON of /admin/office/data. Pure functions: the server uses them for the first
// paint and the browser for every update. All text from the data goes through esc().
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const thumb = (id) => `/admin/office/thumb/${Number(id)}`;

// ---------- People: flat drawings of Mongolian office staff. The pose tells the state, colour only helps.
// Poses: hand (waits for the viewer), work, study, idea, done, rest.
const SKIN = ['#EBBE98', '#DFAA80', '#E5B48C'];
const INK = '#1D191F';
const HAIR = {
  short: ['', '<path d="M47 57Q44 31 70 30Q96 31 93 57Q90 46 81 43Q64 48 55 43Q50 48 47 57Z"/>'],
  side: ['', '<path d="M47 58Q43 32 68 29Q97 29 93 58Q91 50 88 45Q74 46 62 39Q56 47 50 48Z"/>'],
  bob: ['<path d="M43 62Q41 29 70 28Q99 29 97 62L98 79Q91 85 84 80H56Q49 85 42 79Z"/>', '<path d="M49 54Q50 35 70 35Q90 35 91 54Q84 42 70 46Q56 42 49 54Z"/>'],
  long: ['<path d="M43 62Q41 28 70 27Q99 28 97 62L103 108Q92 114 84 104H56Q48 114 37 108Z"/>', '<path d="M49 56Q49 35 69 35Q91 35 91 56Q88 44 69 39Q54 44 49 56Z"/>'],
  bun: ['<circle cx="70" cy="25" r="10"/>', '<path d="M48 56Q46 32 70 31Q94 32 92 56Q88 43 70 41Q52 43 48 56Z"/>'],
  tail: ['<path d="M86 38Q112 44 106 92Q97 90 95 72Q94 54 84 46Z"/>', '<path d="M48 56Q45 31 70 30Q95 31 92 56Q86 42 66 42Q54 45 48 56Z"/>'],
};
const STYLES = Object.keys(HAIR);
// Each agent keeps one look.
const LOOK = {
  manager: { h: 'side', sk: 1, c: '#24395F' }, strategist: { h: 'bun', sk: 0, c: '#E0A33A' }, copywriter: { h: 'short', sk: 2, gl: 1, c: '#3F7D86' },
  designer: { h: 'bob', sk: 0, c: '#B8546A' }, composer: { h: 'short', sk: 1, c: '#6A7F3F' }, critic: { h: 'long', sk: 2, gl: 1, c: '#5B4B86' },
  video: { h: 'side', sk: 0, c: '#4A5A78' }, support: { h: 'tail', sk: 0, hs: 1, c: '#D9772B' }, sales: { h: 'short', sk: 1, c: '#2F6E55' },
  analyst: { h: 'long', sk: 1, c: '#3E63A8' }, kb: { h: 'bun', sk: 2, gl: 1, c: '#8A5B3C' },
};
const SHIRTS = ['#B8546A', '#4B7A5A', '#3E63A8', '#D9772B', '#5B4B86', '#3F7D86'];
// A customer's look comes from the chat number only, never from a name.
const lookOf = (id) => ({ h: STYLES[id % 6], sk: id % 3, c: SHIRTS[(id * 5 + 1) % 6] });

const face = (o) => {
  const s = SKIN[o.sk];
  return `<g fill="${INK}">${HAIR[o.h][0]}</g><rect x="62" y="74" width="16" height="20" rx="7" fill="${s}"/><path d="M62 84Q70 91 78 84V90H62Z" fill="#000" opacity=".12"/><ellipse cx="70" cy="60" rx="21" ry="24" fill="${s}"/><circle cx="48.5" cy="62" r="4" fill="${s}"/><circle cx="91.5" cy="62" r="4" fill="${s}"/><ellipse cx="57" cy="69" rx="4.5" ry="3" fill="#D9705E" opacity=".35"/><ellipse cx="83" cy="69" rx="4.5" ry="3" fill="#D9705E" opacity=".35"/>
<path d="M57 55q5-3 9-1M74 54q5-2 9 1" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"/><path d="M58 61.5q4-3.5 8 0M74 61.5q4-3.5 8 0" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/><path d="M64 71q6 5 12 0" fill="none" stroke="#8A4A3A" stroke-width="2.2" stroke-linecap="round"/>
<g fill="${INK}">${HAIR[o.h][1]}</g>${o.gl ? '<g fill="none" stroke="#33405E" stroke-width="2"><circle cx="61.5" cy="62" r="7"/><circle cx="78.5" cy="62" r="7"/><path d="M68.5 62h3"/></g>' : ''}${o.hs ? '<path d="M47 60Q46 27 70 27Q94 27 93 60" fill="none" stroke="#33405E" stroke-width="4"/><rect x="42" y="56" width="9" height="15" rx="4" fill="#F0913A"/><rect x="89" y="56" width="9" height="15" rx="4" fill="#F0913A"/><path d="M46 70Q48 82 60 79" fill="none" stroke="#33405E" stroke-width="2.5"/>' : ''}`;
};
const head = (o) => `<svg viewBox="40 14 60 72" aria-hidden="true">${face(o)}</svg>`;
const body = (c) => `<path d="M36 142Q37 91 62 90Q70 96 78 90Q103 91 104 142Z" fill="${c}"/><path d="M60 90L70 103L80 90" fill="none" stroke="#fff" stroke-width="3.5" stroke-linejoin="round" opacity=".9"/>`;
const arm = (d, c) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="13" stroke-linecap="round"/><path d="${d}" fill="none" stroke="#000" stroke-width="13" stroke-linecap="round" opacity=".1"/>`;
const hand = (x, y, o) => `<circle cx="${x}" cy="${y}" r="6.5" fill="${SKIN[o.sk]}"/>`;
const CHAIR = '<rect x="42" y="86" width="56" height="60" rx="14" fill="#33405E" opacity=".55"/>';
const LAPTOP = '<rect x="44" y="116" width="52" height="33" rx="4" fill="#C6CFDE"/><rect x="44" y="116" width="52" height="33" rx="4" fill="#33405E" opacity=".12"/><circle cx="70" cy="132" r="4" fill="#fff"/>';
const DESK = '<rect class="of-d1" x="6" y="148" width="128" height="9" rx="3"/><rect class="of-d2" x="14" y="157" width="112" height="21"/>';

/** One person at a desk. item: what the raised hand holds. */
export function person(o, pose, item = '') {
  const c = o.c;
  let g;
  if (pose === 'work') g = `${CHAIR}${body(c)}${face(o)}<g class="of-ty">${arm('M44 110Q36 128 54 136', c)}${hand(56, 136, o)}</g><g class="of-ty of-l8">${arm('M96 110Q104 128 86 136', c)}${hand(84, 136, o)}</g>${LAPTOP}<g class="of-i2"><circle class="of-ty" cx="112" cy="44" r="4"/><circle class="of-ty of-l8" cx="123" cy="44" r="4"/><circle class="of-ty" cx="134" cy="44" r="4"/></g>`;
  else if (pose === 'hand') g = `<g transform="translate(0,-8)">${body(c)}${arm('M44 112Q34 128 46 146', c)}${hand(47, 148, o)}<g class="of-wv">${arm('M95 110Q118 98 116 58', c)}${item}${hand(116, 46, o)}</g>${face(o)}</g>`;
  else if (pose === 'done') g = `${CHAIR}${body(c)}${face(o)}${arm('M44 110Q36 130 52 140', c)}${hand(54, 141, o)}${arm('M96 110Q108 124 92 112', c)}<rect x="76" y="98" width="17" height="17" rx="3" fill="#fff"/><path d="M76 103q-7 0-6 5t6 4" fill="none" stroke="#fff" stroke-width="3"/>${hand(92, 110, o)}<path class="of-up of-s2" d="M81 93q-4-5 0-9M88 93q-4-5 0-9" fill="none" stroke-width="2" stroke-linecap="round"/><circle class="of-ok" cx="118" cy="138" r="11"/><path d="M113 138l4 4 7-8" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
  else if (pose === 'rest') g = `${CHAIR}${body(c)}${face(o)}${arm('M44 110Q34 132 58 142', c)}${arm('M96 110Q106 132 82 142', c)}${hand(61, 142, o)}${hand(79, 142, o)}`;
  else if (pose === 'study') g = `${CHAIR}${body(c)}${face(o)}${arm('M44 110Q34 130 50 136', c)}${arm('M96 110Q106 130 90 136', c)}<path d="M70 120Q56 112 40 116V146Q56 142 70 149Q84 142 100 146V116Q84 112 70 120Z" fill="#fff" stroke="#8EA2C9" stroke-width="2"/><path d="M70 120V149" stroke="#8EA2C9" stroke-width="2"/><path d="M46 123q10-3 18 2M46 131q10-3 18 2M94 123q-10-3-18 2M94 131q-10-3-18 2" fill="none" stroke="#B9C6DF" stroke-width="2"/>${hand(43, 138, o)}<g class="of-look">${hand(97, 138, o)}<path d="M104 128l8 8" stroke="#33405E" stroke-width="5" stroke-linecap="round"/><circle cx="98" cy="121" r="10" fill="#BFE0F5" fill-opacity=".75" stroke="#33405E" stroke-width="3.5"/></g>`;
  else g = `${CHAIR}${body(c)}${face(o)}${arm('M44 110Q34 132 58 142', c)}${arm('M96 110Q112 104 104 84', c)}${hand(61, 142, o)}${hand(104, 78, o)}<g class="of-glow"><path d="M116 22a15 15 0 0 1 9 27v7h-18v-7a15 15 0 0 1 9-27z" fill="#FFC94D"/><path d="M108 60h16M110 65h12" stroke="#8A6A1F" stroke-width="3" stroke-linecap="round"/><path d="M116 14V8M94 30l-6-3M138 30l6-3" stroke="#F0913A" stroke-width="3" stroke-linecap="round"/></g>`;
  return `<svg viewBox="0 0 140 178" aria-hidden="true"><g class="of-me">${g}</g>${DESK}</svg>`;
}

/** The same person on their feet, for the walk to a colleague's desk. With a post: they carry its picture. */
export function walker(key, post) {
  const o = LOOK[key] || lookOf(1);
  return `<svg viewBox="24 10 104 154" aria-hidden="true"><g class="of-legs"><path class="of-lg" d="M58 136v22" stroke="#33405E" stroke-width="14" stroke-linecap="round"/><path class="of-lg of-lg2" d="M82 136v22" stroke="#33405E" stroke-width="14" stroke-linecap="round"/></g>${body(o.c)}${face(o)}${arm('M44 110Q38 126 42 138', o.c)}${hand(42, 140, o)}${arm('M96 110Q110 118 106 104', o.c)}${post ? `<rect x="92" y="66" width="34" height="42" rx="3" fill="#fff" stroke="#14223B"/>${pic(post, 94, 68, 30, 38)}` : ''}${hand(106, 106, o)}</svg>`;
}

const PLAY = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#14223B"/><path d="M${x + w * 0.38} ${y + h * 0.36}v${h * 0.28}l${w * 0.3} ${-h * 0.14}z" fill="#F0913A"/>`;
// A post picture inside an SVG: the poster, a play card for a reel, or a sheet with lines for text only.
const pic = (p, x, y, w, h) => (p?.pic && p.id ? `<image href="${thumb(p.id)}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMin slice"/>`
  : p?.video || p?.reel ? PLAY(x, y, w, h)
    : `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#fff" stroke="#B9C6DF"/><path d="M${x + w * 0.16} ${y + h * 0.3}h${w * 0.68}M${x + w * 0.16} ${y + h * 0.5}h${w * 0.68}M${x + w * 0.16} ${y + h * 0.7}h${w * 0.4}" stroke="#8EA2C9" stroke-width="3" stroke-linecap="round"/>`);
const HELD = {
  manager: (d) => `<rect x="86" y="-36" width="64" height="80" rx="3" fill="#fff" stroke="#14223B" stroke-width="1.5"/>${pic(d.posts[0], 89, -33, 58, 74)}`,
  sales: () => '<g class="of-rg"><rect x="103" y="2" width="26" height="46" rx="5" fill="#14223B"/><rect x="106" y="7" width="20" height="33" rx="2" fill="#F0913A"/></g><path d="M95 10q-6 9 0 18M137 10q6 9 0 18" fill="none" stroke="#C4281C" stroke-width="3" stroke-linecap="round"/>',
  kb: () => '<path d="M94 -6h44v52h-44z" fill="#B8546A"/><path d="M99 -6v52" stroke="#fff" stroke-width="2"/><text x="111" y="30" font-size="26" font-weight="800" fill="#fff" font-family="Manrope,Inter,sans-serif">?</text>',
};

const agentButton = (d, key) => {
  const a = d.agents.find((x) => x.key === key);
  if (!a) return '';
  return `<button type="button" class="of-p of-${a.pose}" data-a="agent" data-v="${esc(a.key)}" aria-haspopup="dialog" aria-label="${esc(`${a.name}, ${a.role}. ${a.word}. ${a.line}${a.unread ? ` ${a.unread} шинэ зурвас.` : ''}`)}">${a.unread ? `<span class="of-mail" aria-hidden="true">${a.unread > 9 ? '9+' : Number(a.unread)}</span>` : ''}${a.pose === 'hand' ? `<span class="of-n" aria-hidden="true">${a.needs > 99 ? '99+' : Number(a.needs)}</span>` : ''}${person(LOOK[a.key] || lookOf(1), a.pose, a.pose === 'hand' ? HELD[a.key]?.(d) || '' : '')}<b>${esc(a.name)}</b><small>${esc(a.word)}</small>${a.progress !== null ? `<i class="of-pr"><i style="width:${Number(a.progress)}%"></i></i>` : ''}</button>`;
};

// Ring over a waiting customer: how much of Messenger's 24 hours is left.
const ring = (h) => {
  const C = 2 * Math.PI * 15;
  return `<circle class="of-rb" cx="70" cy="2" r="15" fill="none" stroke-width="6"/>${h > 0 ? `<circle cx="70" cy="2" r="15" fill="none" stroke="${h < 6 ? '#C4281C' : '#3E8A5B'}" stroke-width="6" stroke-dasharray="${(C * Math.min(1, h / 24)).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 70 2)" stroke-linecap="round"/>` : ''}`;
};
const customer = (c) => {
  const o = lookOf(c.id);
  return `<button type="button" data-a="wait" data-v="${Number(c.id)}" aria-haspopup="dialog" aria-label="${esc(`${c.name}. ${c.waited} хүлээсэн. ${c.left ? `Хариулахад ${c.left} үлдсэн` : 'Хариулах хугацаа дууссан'}`)}"><svg viewBox="28 -22 84 186" aria-hidden="true">${ring(c.hours)}<path d="M50 138h16v24h-16zM74 138h16v24h-16z" fill="#33405E"/>${body(o.c)}${arm('M44 110Q38 126 42 138', o.c)}${hand(42, 140, o)}${arm('M96 110Q102 126 98 138', o.c)}${hand(98, 140, o)}${face(o)}</svg>${esc(c.left || 'хаагдсан')}</button>`;
};

const sky = (h) => {
  const light = h > 7 && h < 18; const edge = h === 7 || h === 17 || h === 18; const day = light || edge;
  return `<div class="of-win" style="background:linear-gradient(${edge ? '#F4A261,#F8D9A8' : light ? '#7FB6E6,#DCEBF6' : '#101B3A,#2C3A66'})" aria-hidden="true"><svg viewBox="0 0 74 84" width="100%"><circle cx="${day ? 50 : 22}" cy="22" r="9" fill="${day ? '#FFF1B8' : '#EDEFF7'}"/><path d="M0 58L16 44L30 56L46 38L74 62V84H0Z" fill="${day ? '#6E8F7A' : '#1B2748'}"/><path d="M6 84V62h12v22M24 84V54h14v30M46 84V64h20v20" fill="${day ? '#E9E2D4' : '#0E1730'}"/></svg></div>`;
};
const COOLER = '<svg width="46" height="84" viewBox="0 0 46 84" aria-hidden="true"><path d="M12 4h22q5 8 3 20v8H9v-8Q7 12 12 4Z" fill="#DDEBF7" stroke="#8FB4D6" stroke-width="2"/>LEVEL<rect class="of-cd" x="5" y="32" width="36" height="48" rx="5" stroke-width="2"/><circle cx="23" cy="46" r="4" fill="#3E63A8"/></svg>';
const cooler = (pct) => { const h = Math.round(26 * Math.min(100, pct) / 100); return COOLER.replace('LEVEL', h ? `<rect x="9.5" y="${32 - h}" width="27" height="${h}" fill="${pct < 20 ? '#E5806F' : '#6FB1E8'}"/>` : ''); };
const EASEL = '<svg width="86" height="92" viewBox="0 0 86 92" aria-hidden="true"><path class="of-leg" d="M20 90L36 10M66 90L50 10M43 60V90" stroke-width="5" stroke-linecap="round"/><rect class="of-cd" x="8" y="12" width="70" height="52" rx="4" stroke-width="2"/><path d="M18 54V42h8v12M31 54V32h8v22M44 54V38h8v16" fill="#6F8FCB"/><path d="M57 54V24h8v30" fill="#F0913A"/></svg>';
const BOOKS = [['#3E63A8', 36], ['#E0A33A', 30], ['#4B7A5A', 38], ['#B8546A', 33], ['#3F7D86', 36], ['#D9772B', 29], ['#5B4B86', 37], ['#8EA2C9', 32]];

function calendar(d) {
  return `<div class="of-cal">${d.wall.map((w) => {
    const it = w.items[0];
    const label = `${w.day} ${w.num}: ${w.items.length ? `${w.items.length} пост, ${w.items.map((x) => x.time).join(', ')}` : 'хоосон'}`;
    return `<button type="button" class="${w.today ? 'of-t' : ''}" data-a="day" data-v="${esc(w.date)}" aria-haspopup="dialog" aria-label="${esc(label)}"${w.items.length ? '' : ' disabled'}><span>${esc(w.day)} <b>${Number(w.num)}</b></span><span class="of-slot" data-day="${esc(w.date)}">${it ? `<svg viewBox="0 0 40 50" preserveAspectRatio="xMidYMin slice" aria-hidden="true">${pic(it, 0, 0, 40, 50)}</svg>` : ''}${w.items.length > 1 ? `<i class="of-more">${w.items.length}</i>` : ''}</span></button>`;
  }).join('')}</div>`;
}

function results(d) {
  const items = d.results?.items || [];
  if (!items.length) return `<div class="of-tv of-off"><span>${d.results ? 'Тоолох пост алга' : 'Analyst анхны тайлангаа гаргаагүй'}</span></div>`;
  const max = Math.max(1, ...items.map((x) => x.value));
  return `<svg class="of-tv" viewBox="0 0 220 150" role="img" aria-label="${esc(`Шилдэг пост: ${items.map((x) => `${x.title || 'пост'} ${x.value} ${x.unit}`).join('; ')}`)}">${items.map((x, i) => {
    const k = Math.max(3, 62 * x.value / max); const l = 12 + i * 52;
    return `<rect x="${l}" y="${(96 - k).toFixed(1)}" width="40" height="${k.toFixed(1)}" rx="4" fill="${i ? '#6F8FCB' : '#F0913A'}"/><text x="${l + 20}" y="${(90 - k).toFixed(1)}" text-anchor="middle" font-size="15" font-weight="700" fill="#DCE4F3">${Number(x.value)}</text>${pic(x, l + 4, 101, 32, 40)}`;
  }).join('')}</svg>`;
}

function shelf(d) {
  const gaps = Math.min(4, d.questions.length);
  const books = (from, to) => BOOKS.slice(from, to).map(([c, h]) => `<i style="background:${c};height:${h}px"></i>`).join('');
  const row = (n, from) => `<span class="of-sh">${books(from, from + 7 - n * 2)}${'<u>?</u>'.repeat(n)}</span>`;
  return `<button type="button" class="of-shelf" data-a="agent" data-v="kb" aria-haspopup="dialog" aria-label="${gaps ? `Бот хариулж чадаагүй ${d.questions.length} асуулт` : 'Дутуу хариулт алга'}">${row(Math.ceil(gaps / 2), 0)}${row(Math.floor(gaps / 2), 1)}</button>`;
}

export const handsLine = (d) => `${d.hands ? `${Number(d.hands)} ажилтан таныг хүлээж байна` : 'Таныг хүлээж буй ажил алга'}${d.chat ? '. Ажилтан дээр дараад чатлаарай' : ''}`;

/** The four rooms. */
export function scene(d) {
  const P = (k) => agentButton(d, k);
  const queue = d.waiting.slice(0, 3);
  return `<section class="of-room of-a" aria-label="Удирдлагын өрөө"><div class="of-row of-top"><div class="of-g"><h2>7 хоногийн хана</h2>${calendar(d)}</div>${sky(d.hour)}</div>
<div class="of-row of-mgr">${P('manager')}<button type="button" class="of-sm" data-a="story" data-v="0" aria-haspopup="dialog">${EASEL}<b>Өглөөний тайлан</b></button>${d.budget === null ? '' : `<div class="of-sm"><span aria-hidden="true">${cooler(d.budget)}</span><b>${Number(d.budget)}%</b>AI төсөв үлдсэн</div>`}</div></section>
<section class="of-room of-b" aria-label="Контент студи"><h2>Контент студи</h2><div class="of-six">${['strategist', 'copywriter', 'designer', 'composer', 'critic', 'video'].map(P).join('')}</div></section>
<section class="of-room of-c" aria-label="Харилцагчийн танхим"><div><h2>Харилцагчийн танхим</h2><p class="of-bub">${d.talking ? `<span aria-hidden="true">${Array.from({ length: Math.min(5, d.talking) }, (_, i) => `<i>${head(lookOf(i + 2))}</i>`).join('')}</span>Бот сүүлийн цагт ${Number(d.talking)} хүнтэй ярьсан` : 'Бот сүүлийн цагт чатлаагүй'}</p></div>
<div class="of-row of-hall"><div class="of-q">${queue.length ? queue.map(customer).join('') : '<p>Хүлээж буй хүн алга</p>'}${d.waiting.length > 3 ? `<a href="/admin/conversations?status=human">+${d.waiting.length - 3}</a>` : ''}</div>${P('support')}${P('sales')}</div></section>
<section class="of-room of-e" aria-label="Үр дүн ба мэдлэг"><div class="of-row of-eh"><h2>Үр дүн ба мэдлэг</h2>${boostSign(d)}</div><div class="of-res">${results(d)}${shelf(d)}${P('analyst')}${P('kb')}</div></section>
${talkCard(d)}`;
}

// ---------- Boosts: paid promotion. The sign in the room says where it stands; the sheet is where it is decided.
export const usd = (cents) => `$${(Number(cents || 0) / 100).toFixed(2).replace(/\.00$/, '')}`;
const HORN = '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4l3 .6V9.4zM7.5 9.2v5.6L19 19V5z" fill="#F0913A"/><path d="M8.5 15.5l1 4.5h3l-1-3.6" fill="none" stroke="#F0913A" stroke-width="2" stroke-linejoin="round"/></svg>';
function boostSign(d) {
  const b = d.boosts; if (!b) return '';
  const cents = b.running.reduce((s, x) => s + (x.spend || 0), 0); const most = b.running.reduce((s, x) => s + x.cents, 0);
  const word = b.pending.length ? `${b.pending.length} санал` : b.running.length ? `${usd(cents)} / ${usd(most)}` : b.missing.length ? 'унтраалттай' : 'чөлөөтэй';
  return `<button type="button" class="of-horn${b.pending.length ? ' of-call' : ''}" data-a="boosts" aria-haspopup="dialog" aria-label="Бүүст: ${esc(word)}">${HORN}<span>Бүүст<b>${esc(word)}</b></span></button>`;
}

/** What the owner is about to pay for, in full: nothing of it is left to another page. */
const boostFacts = (x) => `<dl class="of-facts"><div><dt>Хамгийн ихдээ</dt><dd class="of-big">${usd(x.cents)}</dd></div><div><dt>Хугацаа</dt><dd>${Number(x.days)} хоног</dd></div><div><dt>Зорилго</dt><dd>Messenger-ээр бичүүлэх</dd></div><div><dt>Хэнд</dt><dd>Монгол, ${Number(x.ageMin)}-${Number(x.ageMax)}${x.ageMax === 65 ? '+' : ''} нас</dd></div></dl>`;
const boostPost = (x) => `<div class="of-bp">${x.image ? `<img src="${esc(x.image)}" alt="" referrerpolicy="no-referrer">` : ''}<div><b>${esc(x.page)}</b><p>${esc(x.text.length > 260 ? `${x.text.slice(0, 258).trimEnd()}…` : x.text)}</p>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">Постыг Facebook дээр нээх</a>` : ''}</div></div>`;
function boostAsk(d, x) {
  const b = d.boosts; const left = b.month === null ? null : Math.max(0, b.month - b.used);
  const no = b.missing.length ? `${b.missing.join('. ')}.` : x.cents > b.most ? `Таны нэг бүүстийн хязгаар ${usd(b.most)}. Төсвийг багасгана уу.` : x.cents > left ? `Энэ сард ${usd(left)} үлдсэн. Төсвийг багасгана уу.` : '';
  const num = (name, label, v, min, max, step = 1) => `<label>${label}<input name="${name}" type="number" inputmode="decimal" min="${min}" max="${max}" step="${step}" value="${esc(v)}"></label>`;
  return `<li data-boost="${Number(x.id)}">${boostPost(x)}${x.reason ? `<p class="of-crit"><b>Analyst:</b> ${esc(x.reason)}</p>` : ''}${boostFacts(x)}
${no ? `<p class="of-warn">${esc(no)}${b.missing.length ? ' <a href="/admin/boosts">Тохируулах</a>' : ''}</p>` : ''}
<div class="of-act2" data-p="main"><button type="button" data-a="bno" data-v="${Number(x.id)}">Татгалзах</button><button type="button" data-a="bpanel" data-v="edit">Өөрчлөх</button><button type="button" class="of-go" data-a="bpanel" data-v="sure"${no ? ' disabled' : ''}>Батлах</button></div>
<div class="of-act2 of-wrap" data-p="sure" hidden><p>Таны картаас ${usd(x.cents)} хүртэл зарцуулна. ${Number(x.days)} хоногийн дараа өөрөө зогсоно, хүссэн үедээ эндээс зогсоож болно.</p><button type="button" data-a="bpanel" data-v="main">Буцах</button><button type="button" class="of-go" data-a="bok" data-v="${Number(x.id)}" data-rev="${Number(x.rev)}" data-cents="${Number(x.cents)}" data-days="${Number(x.days)}">Тийм, ${usd(x.cents)} хүртэл</button></div>
<form class="of-bf" data-p="edit" data-v="${Number(x.id)}" data-rev="${Number(x.rev)}" hidden>${num('budget', 'Нийт төсөв, $', x.cents / 100, 1, 1000, 0.01)}${num('days', 'Хоног', x.days, 1, 14)}${num('age_min', 'Нас, доод', x.ageMin, 18, 65)}${num('age_max', 'Нас, дээд', x.ageMax, 18, 65)}<div class="of-act2"><button type="button" data-a="bpanel" data-v="main">Буцах</button><button type="submit" class="of-go">Хадгалах</button></div></form></li>`;
}
function boostRun(x) {
  const pct = Math.min(100, Math.round(100 * (x.spend || 0) / x.cents));
  const say = x.delivery === 'DISAPPROVED' ? '<p class="of-warn">Meta зарыг зөвшөөрөөгүй. Шалтгааныг Ads Manager дээрээс харна.</p>' : ['PENDING_REVIEW', 'IN_PROCESS'].includes(x.delivery) ? '<p class="of-crit">Meta зарыг шалгаж байна. Зөвшөөрсний дараа хүмүүст харагдана.</p>' : '';
  return `<li data-boost="${Number(x.id)}">${boostPost(x)}<p><b>${esc(x.word)}</b>${x.ends ? `, ${esc(x.ends)} хүртэл` : ''}</p>${say}${x.status === 'unknown' ? '<p class="of-warn">Эхэлсэн эсэхийг Meta хараахан баталгаажуулаагүй.</p>' : ''}
<p class="of-spent"><strong>${x.spend === null ? '…' : usd(x.spend)}</strong> / ${usd(x.cents)} зарцуулсан</p><i class="of-meter"><i style="width:${pct}%"></i></i>
<p>${x.read ? `${Number(x.reach || 0)} хүнд хүрсэн, ${Number(x.chats || 0)} чат эхэлсэн. <span class="of-mut">${esc(x.read)}-д Meta-гаас уншсан</span>` : '<span class="of-mut">Үр дүн 10 минут тутам шинэчлэгдэнэ.</span>'}</p>
${x.status === 'starting' ? '' : `<div class="of-act2" data-p="main"><button type="button" data-a="bpanel" data-v="halt">Зогсоох</button></div><div class="of-act2 of-wrap" data-p="halt" hidden><p>Зогсоовол дахин үргэлжлүүлэхгүй. Дахин явуулахад шинэ санал, шинэ зөвшөөрөл хэрэгтэй.</p><button type="button" data-a="bpanel" data-v="main">Буцах</button><button type="button" class="of-bad" data-a="bstop" data-v="${Number(x.id)}">Тийм, зогсоо</button></div>`}</li>`;
}
export function boostSheet(d) {
  const b = d.boosts; if (!b) return '';
  const past = b.past.map((x) => `<li><b>${esc(x.word)}</b> ${esc(x.page)}: ${esc(x.text.split('\n')[0].slice(0, 70))}<br><span class="of-mut">${['stopped', 'finished'].includes(x.status) ? `${x.spend === null ? '…' : usd(x.spend)} / ${usd(x.cents)}, ${Number(x.chats || 0)} чат` : x.error ? esc(x.error) : `${usd(x.cents)}, ${Number(x.days)} хоног`}</span></li>`).join('');
  return `<div class="of-body"><h2 id="of-h">Бүүст</h2><p class="of-mut">${b.month === null ? 'Зардлын хязгаар тавиагүй тул бүүст унтраалттай.' : `Энэ сард ${usd(b.used)} / ${usd(b.month)}. Нэг бүүстэд ${usd(b.most)} хүртэл.`} <a href="/admin/boosts">Тохиргоо</a></p>
${b.soon ? '<p class="of-warn">Meta-гийн зарын холболтын хугацаа удахгүй дуусна. <a href="/admin/boosts">Дахин холбох</a></p>' : ''}
${b.running.length ? `<h3>Явж байгаа</h3><ul class="of-sug">${b.running.map(boostRun).join('')}</ul>` : ''}
${b.pending.length ? `<h3>Таны шийдвэр хүлээж буй</h3><ul class="of-sug">${b.pending.map((x) => boostAsk(d, x)).join('')}</ul>` : ''}
<p><button type="button" class="of-link" data-a="bfind">Analyst-аар пост сонгуулах</button></p>
${past ? `<h3>Өмнөх</h3><ul class="of-plain">${past}</ul>` : ''}</div>`;
}

/** The last exchanges as a chat. The scene plays the same ones, so nothing is only in the movement. */
export function talkCard(d) {
  const name = new Map(d.agents.map((a) => [a.key, a.name]));
  const rows = [...d.talk].reverse().slice(0, 20).map((x) => `<li><span class="of-av" aria-hidden="true">${head(LOOK[x.from] || lookOf(1))}</span><div><p class="of-by"><b>${esc(name.get(x.from))}</b> → <b>${esc(name.get(x.to))}</b><time>${esc(x.when)}</time></p><p class="of-say">${esc(x.text || 'Мэдээлэл дамжуулсан')}</p>${x.reply ? `<p class="of-say of-re"><b>${esc(name.get(x.to))}:</b> ${esc(x.reply)}</p>` : ''}</div>${x.id ? `<a class="of-th" href="/admin/approvals?post=${Number(x.id)}" aria-label="Пост ${Number(x.id)}"><svg viewBox="0 0 40 50" aria-hidden="true">${pic(x, 0, 0, 40, 50)}</svg></a>` : ''}</li>`).join('');
  return `<section class="of-talk" aria-label="Хоорондын яриа"><h2>Хоорондын яриа <span class="of-mut">сүүлийн 7 хоног</span></h2>${rows ? `<ul tabindex="0">${rows}</ul>` : '<p class="of-mut">Одоогоор солилцсон мэдээлэл алга.</p>'}</section>`;
}

// ---------- Sheets
const two = (n) => String(n).padStart(2, '0');
const DAYS = ['Ням', 'Даваа', 'Мягмар', 'Лхагва', 'Пүрэв', 'Баасан', 'Бямба'];
/** What the approve button does for a local "YYYY-MM-DDTHH:MM" time. nowLocal is the office's own clock. */
export function approveLabel(at, nowLocal) {
  if (!at) return { text: 'Яг одоо нийтлэх', now: true, ok: true };
  const a = Date.parse(`${at.slice(0, 16)}:00Z`); const n = Date.parse(`${nowLocal.slice(0, 16)}:00Z`);
  if (Number.isNaN(a)) return { text: 'Цагаа шалгана уу', ok: false };
  if (a - n < 10 * 60_000) return { text: 'Цаг нь өнгөрсөн', ok: false, hint: 'Нийтлэх цаг дор хаяж 10 минутын дараа байна. Шинэ цаг сонгоно уу.' };
  const d = new Date(a);
  return { text: `${DAYS[d.getUTCDay()]} ${d.getUTCMonth() + 1}/${d.getUTCDate()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}-д товлох`, ok: true };
}
export const REASONS = ['Зураг таарахгүй', 'Текст засах', 'Баримт буруу', 'Цаг тохирохгүй'];

export function postSheet(d, i, nowLocal) {
  const p = d.posts[i];
  const L = approveLabel(p.at, nowLocal);
  const media = p.video ? `<video src="${esc(p.video)}" controls preload="metadata" playsinline></video>`
    : p.images.map((u, k) => `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="Постер ${k + 1}"></a>`).join('') || '<p class="of-mut">Зураггүй пост</p>';
  const nav = d.posts.length > 1 ? `<span class="of-nav"><button type="button" data-a="post" data-v="${i - 1}"${i ? '' : ' disabled'} aria-label="Өмнөх пост">‹</button>${i + 1} / ${d.posts.length}<button type="button" data-a="post" data-v="${i + 1}"${i < d.posts.length - 1 ? '' : ' disabled'} aria-label="Дараагийн пост">›</button></span>` : '';
  return `<div class="of-body"><h2 id="of-h">${esc(p.page)}${p.video ? ', reel' : ''} <span class="of-mut">#${Number(p.id)}</span></h2>${nav}${d.chat ? '<p><button type="button" class="of-link" data-a="talk" data-v="manager">Manager-тай чатлах</button></p>' : ''}
<div class="of-post"><div class="of-media${p.images.length > 1 ? ' of-many' : ''}">${media}</div><div class="of-f">
${p.notes ? `<p class="${p.warn ? 'of-warn' : 'of-crit'}"><b>Critic${p.score === null ? '' : ` ${esc(p.score)}/10`}</b> ${esc(p.notes)}</p>` : p.score === null ? '' : `<p class="of-crit"><b>Critic ${esc(p.score)}/10</b></p>`}
<label>Текст<textarea id="of-cap" maxlength="5000" rows="7">${esc(p.caption)}</textarea></label>
<label>Нийтлэх цаг, Улаанбаатар<input id="of-at" type="datetime-local" value="${esc(p.at)}"></label><p class="of-hint" id="of-hint">${esc(L.hint || '')}</p></div></div></div>
<div class="of-act" id="of-act"><button type="button" data-a="no">Татгалзах</button><button type="button" class="of-go" id="of-ok" data-a="ok"${L.ok ? '' : ' disabled'}>${esc(L.text)}</button></div>
<div class="of-act of-why" id="of-why" hidden><p>Юуг нь засах вэ? Агент үүнийг уншина.</p><div class="of-chips">${REASONS.map((r) => `<button type="button" data-a="why" aria-pressed="false">${esc(r)}</button>`).join('')}</div><input id="of-note" maxlength="500" aria-label="Татгалзах шалтгаан" placeholder="Өөр шалтгаан"><button type="button" data-a="nono">Буцах</button><button type="button" class="of-bad" data-a="reject">Татгалзах</button></div>
<div class="of-act of-why" id="of-now" hidden><p>Хуваарьгүй тул Facebook дээр шууд, бүх хүнд харагдана.</p><button type="button" data-a="nono">Буцах</button><button type="button" class="of-go" data-a="now">Тийм, одоо нийтлэх</button></div>`;
}

// What the owner may want to start with. A tap sends it.
const OPENERS = {
  manager: ['Өнөөдөр юу болж байна?', 'Энэ долоо хоногт юу дутуу байна?', 'Өглөөний тайлангаа одоо гарга'],
  strategist: ['Дараагийн 3 санаагаа хэлээч', 'Ямар сэдэв сайн явж байна?'],
  copywriter: ['Chipmo-д нэг caption бичээч', 'Ямар уриалга сайн ажиллаж байна?'],
  designer: ['Ямар загвар хамгийн сайн болсон бэ?', 'Entry-д ямар постер хийвэл гоё вэ?'],
  composer: ['Chipmo-д C72 уншигчийн постер хий', 'Entry-д үнэгүй туршилтын постер хий'],
  critic: ['Сүүлд юуг яагаад буцаасан бэ?', 'Давтагдаж байгаа алдаа юу байна?'],
  video: ['Chipmo-д шинэ reel хий', 'Entry-д шинэ reel хий', 'Сүүлийн reel-үүд ямар байна?'],
  support: ['Хүмүүс юу их асууж байна?', 'Юунд хариулж чадаагүй вэ?'],
  sales: ['Аль лидийг түрүүлж дагах вэ?', 'Лидүүдийг одоо дүгнэ'],
  analyst: ['Аль пост хамгийн сайн явсан бэ?', 'Тайлангаа одоо гарга'],
  kb: ['Мэдлэгт юу дутуу байна?', 'Хариулаагүй асуултуудыг одоо хяна'],
};
const KINDS = { reel: 'Reel', poster: 'Постер', report: 'Тайлан', note: 'Тэмдэглэл' };
/** The messages of one chat. c: { messages, tasks } from the server; sending: words on their way. */
export function chatList(d, key, c, sending = '') {
  const a = d.agents.find((x) => x.key === key); const name = new Map(d.agents.map((x) => [x.key, x.name]));
  const me = (text) => `<li class="of-mine"><p>${esc(text)}</p></li>`;
  const face1 = `<span class="of-av" aria-hidden="true">${head(LOOK[key] || lookOf(1))}</span>`;
  const rows = c.messages.map((m) => (m.role === 'owner' ? me(m.text) : `<li>${face1}<div><p>${esc(m.text)}</p>${m.draft_id ? (d.posts.some((p) => p.id === m.draft_id) ? `<button type="button" class="of-go" data-a="draft" data-v="${Number(m.draft_id)}">Үзээд шийдэх</button>` : `<a href="/admin/approvals?post=${Number(m.draft_id)}">Пост #${Number(m.draft_id)}</a>`) : ''}<time>${esc(m.when)}</time></div></li>`));
  if (sending) rows.push(me(sending), `<li>${face1}<div><p class="of-dots" role="status" aria-label="${esc(a.name)} бичиж байна"><i></i><i></i><i></i></p></div></li>`);
  const todo = c.tasks.map((t) => `<li><span><b>${t.agent === key ? '' : `${esc(name.get(t.agent))}: `}${KINDS[t.kind] || ''}</b> ${t.status === 'working' ? 'хийж байна' : t.kind === 'note' ? 'долоо хоногийн төлөвлөгөөнд' : 'дараалалд'}<br><span class="of-mut">${esc(t.text.slice(0, 140) || 'Сэдвээ өөрөө сонгоно')}</span></span>${t.status === 'open' ? `<button type="button" class="of-link" data-a="drop" data-v="${Number(t.id)}">Болих</button>` : ''}</li>`).join('');
  const open = !rows.length ? `<p class="of-mut">${esc(a.name)}-тай ярьж, ажил өгөөрэй. Бэлэн болсон пост үргэлж таны зөвшөөрлийг хүлээнэ.</p><div class="of-chips">${(OPENERS[key] || []).map((x) => `<button type="button" data-a="ask">${esc(x)}</button>`).join('')}</div>` : '';
  return `${open}<ul class="of-msgs">${rows.join('')}</ul>${todo ? `<ul class="of-todo" aria-label="Даалгавар">${todo}</ul>` : ''}`;
}

/** tab: 'chat' (the owner's conversation, filled by chatList) or 'work'. */
export function agentSheet(d, key, tab = 'work') {
  const a = d.agents.find((x) => x.key === key);
  if (!a) return '';
  const items = d.proposals[key] || [];
  const list = items.slice(0, 20).map((s) => `<li><b>${esc(s.title)}</b><p>${esc(s.body)}</p><div class="of-act2"><button type="button" data-a="sug" data-v="${Number(s.id)}" data-s="dismissed">Хэрэггүй</button>${s.lead ? '<a href="/admin/leads">Лид харах</a>' : ''}<button type="button" class="of-go" data-a="sug" data-v="${Number(s.id)}" data-s="done">Болсон</button></div></li>`).join('');
  const asked = key === 'kb' && d.questions.length ? `<h3>Бот хариулж чадаагүй</h3><ul class="of-plain">${d.questions.slice(0, 6).map((q) => `<li>${esc(q)}</li>`).join('')}</ul><p><a href="/admin/questions">Асуултууд руу очих</a></p>` : '';
  const HINT = { sales: 'Ноорог зурвас. Илгээх нь таны ажил, эндээс юу ч явахгүй.', kb: 'Ноорог хариулт. Мэдлэгт нэмэх нь хүний ажил.' };
  const AFTER = key === 'support' ? 'Зөвшөөрвөл ботын зааварт оруулах ажил болж тэмдэглэгдэнэ.' : 'Зөвшөөрвөл дараагийн ажлаасаа эхлэн дагана.';
  const idea = a.idea ? `<h3>Ажлаа сайжруулах санал</h3><ul class="of-sug" data-agent="${esc(key)}"><li><b>${esc(a.idea.title)}</b><p>${esc(a.idea.body)}</p><p class="of-mut">${AFTER}</p><div class="of-act2"><button type="button" data-a="sug" data-v="${Number(a.idea.id)}" data-s="dismissed">Хэрэггүй</button><button type="button" class="of-go" data-a="sug" data-v="${Number(a.idea.id)}" data-s="done">Зөвшөөрөх</button></div></li></ul>` : '';
  const study = a.study ? `<h3>Сул үеийн судалгаа</h3><p class="of-mut">${a.study.ago === '0 мин' ? 'Сая' : `${esc(a.study.ago)} өмнө`}</p>${a.study.topic ? `<p><b>${esc(a.study.topic)}</b></p>` : ''}${a.study.finding ? `<p>${esc(a.study.finding)}</p>` : ''}` : '';
  const said = d.talk.filter((x) => x.from === key || x.to === key).slice(-4).reverse();
  const who = (k) => esc(d.agents.find((x) => x.key === k)?.name);
  const talk = said.length ? `<h3>Ярилцсан нь</h3><ul class="of-plain">${said.map((x) => `<li><b>${who(x.from)} → ${who(x.to)}</b> <span class="of-mut">${esc(x.when)}</span><br>${esc(x.text || 'Мэдээлэл дамжуулсан')}${x.reply ? `<br><span class="of-mut">${who(x.to)}: ${esc(x.reply)}</span>` : ''}</li>`).join('')}</ul>` : '';
  const who1 = `<div class="of-who"><div class="of-mini">${person(LOOK[a.key], a.pose === 'hand' ? 'rest' : a.pose)}</div><div><h2 id="of-h">${esc(a.name)}</h2><p class="of-mut">${esc(a.role)}</p>${tab === 'chat' ? `<p><b>${esc(a.word)}</b></p>` : ''}</div></div>`;
  const tabs = d.chat ? `<div class="of-tabs">${[['chat', 'Чат'], ['work', items.length || a.idea ? `Ажил, ${items.length + (a.idea ? 1 : 0)} санал` : 'Ажил']].map(([k, t]) => `<button type="button" data-a="tab" data-v="${k}" aria-pressed="${k === tab}">${t}</button>`).join('')}</div>` : '';
  if (d.chat && tab === 'chat') {
    return `<div class="of-top1">${who1}${tabs}</div><div class="of-body of-chat" id="of-chat" tabindex="-1"><p class="of-mut">Ачаалж байна…</p></div>
<form class="of-act of-say" id="of-say"><label class="of-sr" for="of-text">${esc(a.name)}-д бичих</label><textarea id="of-text" rows="1" maxlength="2000" placeholder="Бичих…"></textarea><button type="submit" class="of-go">Илгээх</button></form>`;
  }
  return `<div class="of-top1">${who1}${tabs}</div><div class="of-body">
<p><b>${esc(a.word)}</b>${a.ago ? `, ${esc(a.ago)} өмнө шинэчилсэн` : ''}</p>${a.line ? `<p>${esc(a.line)}</p>` : ''}${a.note && !/^https?:/.test(a.note) ? `<p class="of-mut">${esc(a.note)}</p>` : ''}
${items.length ? `<p class="of-mut">${HINT[key] || ''}</p><ul class="of-sug" data-agent="${esc(key)}">${list}</ul>` : ''}${asked}${idea}${study}${talk}
<p>7 хоногт ${Number(a.week)} ажил дууссан. <a href="/admin/office/${esc(a.key)}">Хийсэн ажил, тайлан</a></p>${d.owner && d.study ? `<p><button type="button" class="of-link" data-a="study" data-v="${esc(a.key)}">Одоо судлуулах</button></p>` : ''}</div>`;
}

export function waitSheet(d, id) {
  const c = d.waiting.find((x) => x.id === Number(id));
  if (!c) return '';
  return `<div class="of-body"><div class="of-who"><div class="of-mini of-hd">${head(lookOf(c.id))}</div><div><h2 id="of-h">${esc(c.name)}</h2><p class="of-mut">${esc(c.waited)} хүлээсэн</p></div></div>
<p class="${c.left && c.hours >= 6 ? 'of-crit' : 'of-warn'}">${c.left ? `Messenger-ээр хариулахад <b>${esc(c.left)}</b> үлдсэн.` : 'Хариулах 24 цаг дууссан. Утсаар холбогдох эсвэл дахин бичихийг хүлээнэ.'}</p>${c.text ? `<blockquote>${esc(c.text)}</blockquote>` : ''}</div>
<div class="of-act"><a class="of-go" href="/admin/c/${Number(c.id)}">Чатыг нээх</a></div>`;
}

export function daySheet(d, date) {
  const w = d.wall.find((x) => x.date === date);
  if (!w) return '';
  return `<div class="of-body"><h2 id="of-h">${esc(w.today ? 'Өнөөдөр' : `${DAYS[new Date(`${w.date}T00:00:00Z`).getUTCDay()]} ${w.date.slice(5).replace('-', '/')}`)}</h2><ul class="of-day">${w.items.map((x) => `<li><svg viewBox="0 0 40 50" aria-hidden="true">${pic(x, 0, 0, 40, 50)}</svg><div><b>${esc(x.time)}</b> ${esc(x.page || '')}<p>${esc(x.title || (x.reel ? 'Reel' : 'Пост'))}</p>${x.id ? `<a href="/admin/approvals?post=${Number(x.id)}">Постыг харах</a>` : ''}</div></li>`).join('')}</ul></div>`;
}

/** The morning report as pictures. Each slide: one drawing and one sentence. Empty slides are left out. */
export function slides(d) {
  const out = [];
  const y = d.yesterday;
  out.push([y.people ? `<div class="of-crowd">${Array.from({ length: Math.min(12, y.people) }, (_, i) => head(lookOf(i * 7 + 3))).join('')}</div>` : `<div class="of-crowd of-dim">${head(lookOf(3))}</div>`,
    y.people ? `Өчигдөр ${y.people} хүн бичсэн${y.leads ? `, ${y.leads} нь лид болсон` : ', лид гараагүй'}` : 'Өчигдөр хэн ч бичээгүй']);
  if (d.pending) out.push([`<div class="of-fan">${d.posts.slice(0, 4).map((p, i, a) => `<svg viewBox="0 0 40 50" style="transform:rotate(${(i - (a.length - 1) / 2) * 7}deg)">${pic(p, 0, 0, 40, 50)}</svg>`).join('')}</div><strong>${Number(d.pending)}</strong>`, d.owner ? 'пост таныг хүлээж байна' : 'пост эзэмшигчийг хүлээж байна']);
  const c = d.waiting.find((x) => x.left);
  if (c) out.push([`<svg class="of-one" viewBox="40 -24 60 112">${ring(c.hours)}<g transform="translate(0,4)">${face(lookOf(c.id))}</g></svg>`, `${c.name}: хариулахад ${c.left} үлдсэн`]);
  const t = d.wall[0]?.items || [];
  out.push([`<div class="of-today">${t.length ? t.slice(0, 3).map((x) => `<span><svg viewBox="0 0 40 50">${pic(x, 0, 0, 40, 50)}</svg>${esc(x.time)}</span>`).join('') : '<svg viewBox="0 0 40 50"><rect x="1" y="1" width="38" height="48" rx="3" fill="none" stroke="#8EA2C9" stroke-width="2" stroke-dasharray="4 4"/></svg>'}</div>`, t.length ? `Өнөөдөр ${t.length} пост` : 'Өнөөдөр пост алга']);
  const ideas = d.agents.filter((a) => a.pose === 'idea');
  if (ideas.length) out.push([`<div class="of-nap">${ideas.slice(0, 3).map((a) => person(LOOK[a.key], 'idea')).join('')}</div>`, `${ideas.map((a) => a.name).slice(0, 3).join(', ')}${ideas.length > 3 ? ` болон ${ideas.length - 3} агент` : ''} ажлаа сайжруулах санаатай`]);
  return out;
}
export const storySheet = (list, i) => `<div class="of-bars" aria-hidden="true">${list.map((_, k) => `<i class="${k <= i ? 'of-on' : ''}"></i>`).join('')}</div><div class="of-pic" aria-live="polite"><div aria-hidden="true">${list[i][0]}</div><p id="of-h">${esc(list[i][1])}</p></div><div class="of-act"><button type="button" data-a="story" data-v="${i - 1}">${i ? 'Буцах' : 'Хаах'}</button><button type="button" class="of-go" data-a="story" data-v="${i + 1}">${i < list.length - 1 ? 'Дараах' : 'Болсон'}</button></div>`;
