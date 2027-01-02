// Building blocks for the /admin dashboard: page shell, theme, icons, small components and charts.
// Everything is server-rendered; every value from the database goes through esc().

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const fmtTime = (t, tzMin = 480) => {
  if (!t) return '';
  const d = new Date(new Date(t).getTime() + tzMin * 60_000);
  return d.toISOString().slice(0, 16).replace('T', ' ');
};

// "5 мин", "3 цаг", "2 өдөр" (or the date for anything older than a week).
export function ago(t, tzMin = 480, now = Date.now()) {
  if (!t) return '';
  const s = Math.max(0, (now - new Date(t).getTime()) / 1000);
  if (s < 60) return 'дөнгөж сая';
  if (s < 3600) return `${Math.floor(s / 60)} мин`;
  if (s < 86400) return `${Math.floor(s / 3600)} цаг`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} өдөр`;
  return fmtTime(t, tzMin).slice(0, 10);
}

const I = (d, extra = '') => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" ${extra}>${d}</svg>`;
export const icon = {
  home: I('<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/>'),
  chat: I('<path d="M4 5.5h16v10H9l-5 4z"/>'),
  leads: I('<circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 19.5c.8-3.3 3.4-5 6.5-5s5.7 1.7 6.5 5"/><path d="M16 5.5a3.5 3.5 0 0 1 0 6.5M18.5 14.8c1.6.8 2.7 2.4 3 4.7"/>'),
  help: I('<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.6"/><circle cx="12" cy="16.9" r=".6" class="dot"/>'),
  pages: I('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9h17M8 9v10.5"/>'),
  moon: I('<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>'),
  out: I('<path d="M14 4.5h4.5v15H14"/><path d="M10 8l-4 4 4 4M6 12h9"/>'),
  back: I('<path d="M15 5l-7 7 7 7"/>'),
  up: I('<path d="M12 18V6M6.5 11.5 12 6l5.5 5.5"/>'),
  down: I('<path d="M12 6v12M6.5 12.5 12 18l5.5-5.5"/>'),
  csv: I('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M5 19.5h14"/>'),
  send: I('<path d="M4 12 20 4l-6 16-3-7z"/>'),
  check: I('<path d="M5 12.5 10 17l9-10"/>'),
  bolt: I('<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>'),
  office: I('<rect x="3.5" y="13" width="17" height="6.5" rx="1.5"/><rect x="7" y="4.5" width="10" height="7" rx="1.5"/><path d="M12 11.5V13"/>'),
  approve: I('<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 12.5l2.5 2.5L16 9.5"/>'),
  lock: I('<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>'),
  inbox: I('<path d="M3.5 13.5 6 5.5h12l2.5 8v5h-17z"/><path d="M3.5 13.5h5l1.5 2.5h4l1.5-2.5h5"/>'),
};

// [key, href, label, icon, ownerOnly]
const NAV = [
  ['overview', '/admin', 'Тойм', icon.home],
  ['chats', '/admin/conversations', 'Чатууд', icon.chat],
  ['leads', '/admin/leads', 'Лидүүд', icon.leads],
  ['questions', '/admin/questions', 'Асуултууд', icon.help],
  ['office', '/admin/office', 'Оффис', icon.office],
  ['approvals', '/admin/approvals', 'Зөвшөөрөл', icon.approve, true],
  ['auto', '/admin/auto', 'Автомат', icon.bolt, true],
  ['pages', '/admin/pages', 'Пэйжүүд', icon.pages, true],
  ['users', '/admin/users', 'Ажилтнууд', icon.leads, true],
  ['audit', '/admin/audit', 'Бүртгэл', icon.check, true],
  ['passkey', '/admin/passkey', 'Нууц үггүй нэвтрэх', icon.lock, true],
];
// Phone tabs: the sections a person decides in. Approvals are the owner's, so staff get questions there instead.
const tabKeys = (user) => ['overview', 'chats', 'leads', user?.role === 'owner' ? 'approvals' : 'questions'];

const CSS = `
:root{color-scheme:light;--bg:#F5F2ED;--surface:#fff;--surface-2:#F3EEE6;--border:#E7E1D7;--text:#14223B;--text-2:#5B6578;--accent:#E68425;--accent-ink:#14223B;--accent-soft:#FBE7D3;--link:#B4580D;--bubble:#14223B;--bubble-ink:#fff;
--good:#1E8A4C;--good-soft:#E4F4EA;--warn:#A85A00;--warn-soft:#FFF1DE;--bad:#C62828;--bad-soft:#FDECEA;--c1:#2D4A7C;--c2:#E68425;--shadow:0 1px 2px rgba(20,34,59,.05),0 4px 14px rgba(20,34,59,.05);--side:#14223B;--side-2:#1C2E4E}
:root[data-theme=dark]{color-scheme:dark;--bg:#0A111E;--surface:#121C2E;--surface-2:#17233A;--border:#22304A;--text:#EEF1F6;--text-2:#9FAAC0;--accent:#F09A45;--accent-ink:#14223B;--accent-soft:#33240F;--link:#F2A65A;--bubble:#24365A;--bubble-ink:#EEF1F6;
--good:#53CF8A;--good-soft:#132C1F;--warn:#F2A65A;--warn-soft:#33260F;--bad:#FF8A80;--bad-soft:#3A1B1B;--c1:#86A8FF;--c2:#F09A45;--shadow:none;--side:#0E1830;--side-2:#17233A}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--bg:#0A111E;--surface:#121C2E;--surface-2:#17233A;--border:#22304A;--text:#EEF1F6;--text-2:#9FAAC0;--accent:#F09A45;--accent-ink:#14223B;--accent-soft:#33240F;--link:#F2A65A;--bubble:#24365A;--bubble-ink:#EEF1F6;
--good:#53CF8A;--good-soft:#132C1F;--warn:#F2A65A;--warn-soft:#33260F;--bad:#FF8A80;--bad-soft:#3A1B1B;--c1:#86A8FF;--c2:#F09A45;--shadow:none;--side:#0E1830;--side-2:#17233A}}
*{box-sizing:border-box}html,body{margin:0}body{font:15px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text);-webkit-font-smoothing:antialiased}
a{color:var(--link);text-decoration:none}
h1,h2,h3,.kpi .v,.brand b,.desk .who b{font-family:Manrope,Inter,system-ui,sans-serif}a:hover{text-decoration:underline}
.ic{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}.ic .dot{fill:currentColor}
.app{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh;background:linear-gradient(to right,var(--side) 240px,transparent 240px)}
.side{position:sticky;top:0;height:100vh;background:var(--side);color:#fff;display:flex;flex-direction:column;padding:18px 14px}
.brand{display:flex;gap:10px;align-items:center;padding:4px 8px 18px}.logo{width:38px;height:38px;border-radius:12px;background:#E68425;color:#14223B;display:grid;place-items:center;font-weight:800;font-size:19px;font-family:Manrope,Inter,sans-serif}
.brand b{display:block;font-size:17px;font-weight:800;color:#fff}.brand span{font-size:12px;color:#9FAAC0}
.nav a{display:flex;gap:11px;align-items:center;padding:10px 12px;border-radius:12px;color:var(--text-2);font-weight:500;margin-bottom:2px}
.side .nav a{color:#C9D1E0}.side .nav a:hover{background:var(--side-2);color:#fff}.side .nav a.on{background:rgba(230,132,37,.16);color:#F2A65A;font-weight:600}
.nav a:hover{background:var(--surface-2);color:var(--text);text-decoration:none}.nav a.on{background:var(--accent-soft);color:var(--link)}
.nav .count{margin-left:auto;background:var(--bad);color:#fff;border-radius:10px;font-size:11px;padding:0 7px;line-height:18px}
.side>.nav{flex:1;overflow:auto}.side .me{padding:12px 8px;border-top:1px solid rgba(255,255,255,.12);font-size:13px;margin-bottom:8px}.side .me b{display:block}.side .me span{color:#9FAAC0;font-size:12px}
.side .iconbtn{border-color:rgba(255,255,255,.16);color:#C9D1E0}.side .iconbtn:hover{background:var(--side-2);color:#fff}
.side .foot{display:flex;gap:6px}
.iconbtn{background:transparent;border:1px solid var(--border);color:var(--text-2);border-radius:10px;padding:8px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:13px}
.iconbtn:hover{color:var(--text);background:var(--surface-2)}
.content{min-width:0;display:flex;flex-direction:column}
.top{display:flex;align-items:center;gap:12px;padding:26px 32px 0}.top h1{font-size:28px;font-weight:800;line-height:1.1;margin:0 0 4px;letter-spacing:-.02em}.top .sub{color:var(--text-2);font-size:13px}.top .act{margin-left:auto;display:flex;gap:8px;flex-wrap:wrap}
main{padding:20px 32px 48px;width:100%;max-width:1440px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:18px 20px;box-shadow:var(--shadow);min-width:0}
.card h3{margin:0 0 12px;font-size:16px;font-weight:800}.card h3 .muted{font-weight:400}
.stack>*+*{margin-top:16px}.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,440px),1fr));gap:16px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}
@media (min-width:1100px){.kpis.k4{grid-template-columns:repeat(4,1fr)}}
.kpi{background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:16px 18px;box-shadow:var(--shadow);color:var(--text);display:block}
a.kpi:hover{border-color:var(--accent);text-decoration:none}.kpi .l{font-size:13px;color:var(--text-2)}.kpi .v{font-size:30px;font-weight:800;letter-spacing:-.02em;margin:4px 0 2px;line-height:1.1}
.delta{font-size:12px;color:var(--text-2);display:flex;align-items:center;gap:3px}.delta .ic{width:14px;height:14px}.delta.up{color:var(--good)}.delta.dn{color:var(--bad)}.delta.neutral .ic{display:none}
.muted{color:var(--text-2);font-size:13px}
.pill{display:inline-flex;align-items:center;gap:4px;border-radius:999px;padding:2px 10px;height:fit-content;align-self:center;line-height:1.5;font-size:12px;font-weight:600;white-space:nowrap}
.pill.bot{background:var(--accent-soft);color:var(--link)}.pill.human{background:var(--warn-soft);color:var(--warn)}.pill.good{background:var(--good-soft);color:var(--good)}.pill.bad{background:var(--bad-soft);color:var(--bad)}.pill.plain{background:var(--surface-2);color:var(--text-2)}
.tbl{overflow-x:auto;margin:0 -4px}table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:9px 10px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
tr:last-child td{border-bottom:0}th{font-size:13px;color:var(--text-2);font-weight:600}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
button,.btn{background:var(--accent);color:var(--accent-ink);border:1px solid transparent;border-radius:999px;padding:9px 16px;font:inherit;font-size:14px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:7px;text-decoration:none;white-space:nowrap}
button:hover,.btn:hover{filter:brightness(1.06);text-decoration:none}button .ic,.btn .ic{width:17px;height:17px}
button.sec,.btn.sec{background:var(--surface);color:var(--text);border-color:var(--border)}button.danger{background:var(--bad);color:#fff}
button[disabled]{opacity:.6;cursor:progress}
input,select,textarea{font:inherit;font-size:15px;padding:9px 12px;border:1px solid var(--border);border-radius:12px;width:100%;background:var(--surface);color:var(--text)}
input:focus,select:focus,textarea:focus,button:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.grow{flex:1}form.inline{display:inline}
.chips{display:flex;gap:6px;flex-wrap:wrap}.chip{padding:5px 12px;border-radius:999px;border:1px solid var(--border);color:var(--text-2);font-size:13px;font-weight:500;background:var(--surface)}
.chip:hover{text-decoration:none;color:var(--text)}.chip.on{background:var(--text);border-color:var(--text);color:var(--bg)}
.flash{padding:10px 14px;border-radius:10px;margin-bottom:16px;font-size:14px;display:flex;gap:8px;align-items:center}.flash.ok{background:var(--good-soft);color:var(--good)}.flash.err{background:var(--bad-soft);color:var(--bad)}
.empty{text-align:center;padding:36px 16px;color:var(--text-2)}.empty .ic{width:36px;height:36px;stroke-width:1.4;margin-bottom:6px}.empty b{display:block;color:var(--text);margin-bottom:2px}
.meter{background:var(--surface-2);border-radius:99px;height:8px;overflow:hidden}.meter>span{display:block;height:100%;background:var(--accent);border-radius:99px}.meter.warn>span{background:var(--bad)}
.legend{display:flex;gap:16px;font-size:13px;color:var(--text-2);margin:-4px 0 8px}.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px}
.chart svg{width:100%;height:auto;display:block;overflow:visible}.chart .s1{fill:var(--c1)}.chart .s2{fill:var(--c2)}.chart .gl{stroke:var(--border)}.chart .ax{fill:var(--text-2);font-size:11px}.chart .base{stroke:var(--text-2);opacity:.5}
.chart g.b:hover path{filter:brightness(1.15)}.chart .hit{fill:transparent}
.list a.item{display:flex;gap:12px;padding:11px 12px;border-radius:12px;color:var(--text);align-items:flex-start}.list a.item:hover{background:var(--surface-2);text-decoration:none}.list a.item.on{background:var(--accent-soft)}
.av{width:38px;height:38px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:14px;flex:none;color:#fff}
.item .main{min-width:0;flex:1}.item .t1{display:flex;gap:8px;align-items:center}.item .t1 b{font-size:14px}.item .t1 .muted{margin-left:auto;font-size:12px}
.item .t2{color:var(--text-2);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.inbox{display:grid;grid-template-columns:360px minmax(0,1fr);gap:16px;align-items:start}
.inbox .listpane{max-height:calc(100vh - 150px);overflow:auto;padding:10px}.inbox .convpane{display:flex;flex-direction:column;height:calc(100vh - 150px);padding:0;overflow:hidden}
.convhead{display:flex;gap:12px;align-items:center;padding:14px 18px;border-bottom:1px solid var(--border)}.convhead .who{flex:1;min-width:0}.convhead .act{margin-left:auto;display:flex;gap:8px}
.leadbar{padding:10px 18px;border-bottom:1px solid var(--border);background:var(--surface-2);font-size:13px}
.msgs{flex:1;overflow:auto;padding:18px;display:flex;flex-direction:column;gap:6px}
.msg{max-width:min(78%,560px);padding:9px 13px;border-radius:16px;white-space:pre-wrap;word-wrap:break-word;font-size:14px}
.msg .meta{display:block;font-size:11px;color:var(--text-2);margin-bottom:2px}
.msg.user{background:var(--surface-2);align-self:flex-start;border-bottom-left-radius:5px}
.msg.assistant{background:var(--bubble);color:var(--bubble-ink);align-self:flex-end;border-bottom-right-radius:5px}.msg.assistant .meta{color:inherit;opacity:.8}
.msg.staff{background:var(--good-soft);color:var(--text);align-self:flex-end;border-bottom-right-radius:5px}
.msg.system{align-self:center;background:transparent;color:var(--text-2);font-size:12px;padding:2px 8px}.msg.system .meta{display:none}
.composer{border-top:1px solid var(--border);padding:12px 18px;display:flex;gap:10px;align-items:flex-end;background:var(--surface)}.composer textarea{resize:none;min-height:42px;max-height:160px}
.window{padding:8px 18px 0;font-size:13px;color:var(--text-2);background:var(--surface);border-top:1px solid var(--border)}.window.soon{color:var(--warn);font-weight:600}.window+.composer{border-top:0;padding-top:8px}.window.closed{padding:14px 18px;background:var(--warn-soft);color:var(--text)}
details.danger{padding:0 18px 12px;font-size:13px;color:var(--text-2)}details.danger summary{cursor:pointer;padding:6px 0}
.tabs-m{display:none}
.switch{display:flex;gap:12px;align-items:flex-start;cursor:pointer}.switch input{appearance:none;-webkit-appearance:none;width:42px;height:24px;border-radius:99px;background:var(--border);position:relative;flex:none;padding:0;border:0;cursor:pointer;transition:background .15s;margin-top:1px}
.switch input::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;transition:left .15s;box-shadow:0 1px 2px rgba(0,0,0,.25)}
.switch input:checked{background:var(--accent)}.switch input:checked::after{left:21px}.switch b{display:block}.switch span{color:var(--text-2);font-size:13px}
.att-list{list-style:none;margin:6px 0 0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:8px;counter-reset:att}
.att-item{position:relative;border:1px solid var(--border);border-radius:10px;overflow:hidden;background:var(--surface-2);display:flex;flex-direction:column;counter-increment:att}
.att-item::before{content:counter(att);position:absolute;top:6px;left:6px;background:rgba(0,0,0,.6);color:#fff;font-size:11px;border-radius:6px;padding:1px 6px}
.att-item img,.att-pdf{display:block;width:100%;aspect-ratio:3/4;object-fit:cover;background:var(--surface)}
.att-pdf{display:flex;align-items:center;justify-content:center;color:var(--bad);font-weight:700;font-size:15px}
.att-nm{font-size:12px;padding:4px 6px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.att-btns{display:flex;gap:3px;padding:4px}.att-btns .ib{flex:1;justify-content:center;padding:3px 0;font-size:13px}
.att-item:first-child [data-act=up],.att-item:last-child [data-act=down]{visibility:hidden}
.att-empty{margin:6px 0 0}.att-add{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}.att-add select{width:auto;max-width:min(280px,100%)}
.imgs{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px}.imgs label{position:relative;display:block;border:2px solid var(--border);border-radius:10px;overflow:hidden;cursor:pointer;background:var(--surface-2)}
.imgs img{display:block;width:100%;aspect-ratio:3/4;object-fit:cover}.imgs input{position:absolute;top:8px;left:8px;width:18px;height:18px;margin:0;accent-color:var(--accent)}
.imgs label:has(input:checked){border-color:var(--accent)}.imgs label:has(input:not(:checked)) img{opacity:.45}.imgs .n{position:absolute;right:6px;bottom:6px;background:rgba(0,0,0,.6);color:#fff;font-size:11px;border-radius:6px;padding:1px 6px}
.leadform{display:grid;grid-template-columns:170px 130px minmax(120px,1fr) auto;gap:8px;align-items:center}
.leadform .st-won{border-color:var(--good);color:var(--good)}.leadform .st-lost{color:var(--bad)}.leadform .st-quoted{color:var(--warn)}
.qs .q{display:flex;gap:14px;align-items:center;padding:6px 0;border-bottom:1px solid var(--border)}.qs .q:last-child{border-bottom:0}.qs .q>a,.qs .q>div{flex:1;min-width:0;display:grid;gap:4px;color:var(--text);padding:10px 12px;border-radius:12px;overflow-wrap:anywhere}.qs .q>a:hover{background:var(--surface-2);text-decoration:none}.qs .go{color:var(--link);font-size:13px;font-weight:600}
.qbar{display:flex;gap:12px;align-items:center;padding:12px 18px;background:var(--accent-soft);border-bottom:1px solid var(--border)}.qbar>div{flex:1;min-width:0;display:grid}.msg.hit{outline:3px solid var(--accent);outline-offset:2px}
.flashrow{display:flex;gap:10px;align-items:center;margin-bottom:16px}.flashrow .flash{flex:1;margin:0}
.note.warn{font-weight:600}.pick{display:flex;gap:10px;align-items:center;padding:10px 14px;border:1px solid var(--border);border-radius:12px;font-weight:600;cursor:pointer;min-height:44px}.pick{margin-bottom:14px}.pick b{margin-left:auto;font-variant-numeric:tabular-nums}.pick.off{color:var(--text-2);font-weight:500;cursor:default;border-style:dashed}.pick:has(input:checked){border-color:var(--accent);background:var(--accent-soft)}
input[type=checkbox][data-pick],input[type=checkbox][data-pick-all]{width:22px;height:22px;flex:none;accent-color:var(--accent);margin:0}
.bulkbar{position:sticky;bottom:12px;z-index:9;display:flex;gap:12px;align-items:center;justify-content:space-between;background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:10px 14px;box-shadow:0 8px 28px rgba(20,34,59,.18)}.bulkbar label{font-weight:600;cursor:pointer;min-height:44px;flex-wrap:nowrap}.bulkbar small{display:block;font-weight:500;font-size:12px;color:var(--text-2);line-height:1.3}.bulkbar button{min-height:44px;flex:none}
.note{background:var(--warn-soft);color:var(--text);border-radius:10px;padding:10px 14px;font-size:13px}
.office{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}
.desk{--s:var(--text-2);background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:16px;display:flex;flex-direction:column;gap:8px;box-shadow:var(--shadow);border-top:4px solid var(--s)}
.desk[data-s=working]{--s:var(--c1)}.desk[data-s=done]{--s:var(--good)}.desk[data-s=waiting]{--s:var(--warn)}.desk.later{opacity:.55}
.desk .who{display:flex;gap:12px;align-items:center}.desk .who b{display:block}.desk .who span{font-size:12px;color:var(--text-2)}
.desk a.who{color:inherit;text-decoration:none}.desk a.who:hover b{text-decoration:underline}
.desk .bot{width:46px;height:46px;flex:none;border-radius:14px;background:var(--surface-2);display:grid;place-items:center;position:relative}
.desk .bot svg{width:34px;height:34px}.desk .bot .eye{fill:var(--s)}
.desk[data-s=working] .bot .eye{animation:blink 1.4s infinite}
.st{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--s)}.st::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--s)}
.desk[data-s=working] .st::before{animation:blink 1.2s infinite}
.desk .task{font-weight:600;font-size:14px}.desk .bar{height:6px;border-radius:9px;background:var(--surface-2);overflow:hidden}.desk .bar i{display:block;height:100%;background:var(--s)}
.typing{display:inline-flex;gap:3px;margin-left:4px}.typing i{width:5px;height:5px;border-radius:50%;background:var(--s);animation:blink 1s infinite}.typing i:nth-child(2){animation-delay:.2s}.typing i:nth-child(3){animation-delay:.4s}
@keyframes blink{50%{opacity:.25}}
@media(prefers-reduced-motion:reduce){.desk *{animation:none!important}}
.draft{display:grid;grid-template-columns:minmax(0,300px) minmax(0,1fr);gap:18px}.draft img{width:100%;border-radius:10px;border:1px solid var(--border);display:block}
.draft .thumbs{display:grid;gap:8px}.draft textarea{width:100%;min-height:180px}
.draft .thumbs video{width:100%;max-height:560px;border-radius:10px;background:#000}
@media(max-width:760px){.draft{grid-template-columns:minmax(0,1fr)}}
.field{display:block}.field>span{display:block;font-size:13px;font-weight:600;margin-bottom:5px}.field small{display:block;color:var(--text-2);font-size:12px;margin-top:4px}
.login{min-height:100vh;display:grid;place-items:center;padding:16px}.login .card{width:100%;max-width:380px;padding:28px}
@media (max-width:900px){
 .app{grid-template-columns:1fr}.side{display:none}
 .top{padding:16px 16px 0}.top h1{font-size:22px}main{padding:14px 16px 96px}
 .tabs-m{display:flex;position:fixed;bottom:0;left:0;right:0;background:var(--surface);border-top:1px solid var(--border);z-index:10;padding:6px 4px calc(6px + env(safe-area-inset-bottom))}
 .tabs-m a{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:2px;font-size:10.5px;white-space:nowrap;color:var(--text-2);padding:4px 0}.tabs-m a{position:relative}.tabs-m .count{position:absolute;top:0;left:calc(50% + 5px);background:var(--bad);color:#fff;border-radius:10px;font-size:10px;font-weight:700;min-width:16px;text-align:center;padding:0 4px;line-height:16px}.tabs-m .count.dot{min-width:0;width:9px;height:9px;padding:0;top:3px}
 .tabs-m a.on{color:var(--link);font-weight:600}.tabs-m a:hover{text-decoration:none}
 .inbox{grid-template-columns:1fr}.inbox .listpane{max-height:none}.inbox.has-conv .listpane{display:none}.inbox:not(.has-conv) .convpane{display:none}
 .inbox .convpane{height:calc(100vh - 170px);height:calc(100dvh - 170px)}.kpi .v{font-size:22px}.msg{max-width:88%}.convhead{padding:10px 12px;gap:8px}.convhead .av{display:none}.convhead button{padding:7px 10px;font-size:13px}
 .draft .thumbs img{max-height:52vh;object-fit:contain}.draft .thumbs video{max-height:60vh}
 .bulkbar{bottom:calc(66px + env(safe-area-inset-bottom))}
 .app{background:none}.qs .q{flex-direction:column;align-items:stretch;gap:4px;padding:10px 0}.qs .q>a,.qs .q>div{padding:6px 4px}.qs .q button{width:100%;justify-content:center}.qbar{padding:10px 12px}
 .leadbar,.msgs,.composer,.window{padding-left:12px;padding-right:12px}
 .hide-m{display:none}.leadform{grid-template-columns:1fr 1fr!important;min-width:0}.leadform input[name=note],.leadform input[type=password],.leadform button{grid-column:1/-1}.leadform button{justify-content:center}.leadform input[type=checkbox]{width:22px!important;height:22px}
 input:not([type=checkbox]):not([type=radio]),select,textarea{font-size:16px;min-height:44px;max-width:100%}input[type=datetime-local],input[type=date]{-webkit-appearance:none;appearance:none}
 button,.btn{min-height:44px}.iconbtn{min-width:44px;min-height:44px;justify-content:center}.chip{padding:9px 14px;font-size:14px}.att-btns .ib{min-height:40px}.top .act{flex-wrap:nowrap;align-items:flex-start}
 .kpis{grid-template-columns:1fr 1fr;gap:10px}.kpi{padding:12px 14px;border-radius:14px}.kpi .v{overflow-wrap:anywhere}.card{padding:16px;border-radius:16px}
 .tbl.rows{overflow:visible;margin:0}.tbl.rows table,.tbl.rows tbody,.tbl.rows tr,.tbl.rows td{display:block;width:auto!important}.tbl.rows tr:has(th){display:none}.tbl.rows tr{padding:12px 0;border-bottom:1px solid var(--border)}.tbl.rows tr:last-child{border-bottom:0}.tbl.rows td{border:0;padding:3px 0;white-space:normal!important;overflow-wrap:anywhere}.tbl.rows td:empty{display:none}.tbl.rows td .hide-m{display:inline}
}
@media (max-width:345px){.bulkbar small{display:none}.att-add select{width:100%}}
@media (min-width:901px){.only-m{display:none}}
`;

// Sets the saved theme before paint, asks before a post goes public at once, disables buttons while a form submits
// (one tick later: a button disabled during the submit event is left out of the form data, and its decision is lost), keeps chats scrolled to the newest message.
const JS = `
(function(){var t=localStorage.getItem('theme');if(t)document.documentElement.dataset.theme=t;})();
document.addEventListener('DOMContentLoaded',function(){
 var m=document.querySelector('.msgs');if(m){var h=m.querySelector('.hit');m.scrollTop=h?Math.max(0,h.offsetTop-m.offsetTop-60):m.scrollHeight;}
 document.querySelectorAll('[data-theme-toggle]').forEach(function(b){b.addEventListener('click',function(){
  var r=document.documentElement,cur=r.dataset.theme||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'),n=cur==='dark'?'light':'dark';
  r.dataset.theme=n;localStorage.setItem('theme',n);});});
 document.addEventListener('submit',function(e){if(e.defaultPrevented)return;var f=e.target,b=e.submitter,at=f.elements&&f.elements.schedule_at;
  if(b&&b.value==='approve'&&at&&!at.value&&!confirm('Нийтлэх цаг хоосон байна. Постыг яг одоо Facebook-т нийтлэх үү?')){e.preventDefault();return;}
  if(f.id==='bulk'){var ps=picked();if(!ps.length||(ps.some(function(x){return x.hasAttribute('data-warn');})&&!confirm('Сонгосон постын дунд шүүмжлэгчийн анхааруулгатай нь бий. Бүгдийг товлох уу?'))){e.preventDefault();return;}
   f.querySelectorAll('[data-edit]').forEach(function(x){x.remove();});
   ps.forEach(function(p){var c=document.querySelector('form[action="/admin/approvals/'+p.value+'"]');if(!c)return;[['caption','caption'],['schedule_at','at']].forEach(function(k){var i=c.elements[k[0]];if(!i||i.value===i.defaultValue)return;
    var h=document.createElement('input');h.type='hidden';h.name=k[1]+'_'+p.value;h.value=i.value;h.dataset.edit='';f.appendChild(h);});});}
  setTimeout(function(){f.querySelectorAll('button:not([type=button])').forEach(function(x){x.disabled=true;});},0);});
 var ta=document.querySelector('.composer textarea');if(ta){ta.addEventListener('input',function(){ta.style.height='auto';ta.style.height=Math.min(ta.scrollHeight,160)+'px';});
  ta.addEventListener('keydown',function(e){if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();ta.form.requestSubmit();}});}
 document.querySelectorAll('.att').forEach(attInit);
 var all=document.querySelector('[data-pick-all]');if(all){var bar=function(){var n=picked().length,b=document.querySelector('[data-bulk]');b.disabled=!n;b.querySelector('span').textContent=n?n+' постыг товлох':'Пост сонго';
   var c=document.querySelectorAll('[data-pick]:not([data-warn])');all.checked=c.length>0&&[].every.call(c,function(x){return x.checked;});};
  all.addEventListener('change',function(){document.querySelectorAll('[data-pick]:not([data-warn])').forEach(function(x){x.checked=all.checked;});bar();});
  document.addEventListener('change',function(e){if(e.target.matches('[data-pick]'))bar();});bar();}
});
function picked(){return [].slice.call(document.querySelectorAll('[data-pick]:checked'));}
function attInit(root){
 var list=root.querySelector('.att-list'),field=root.dataset.field,max=+root.dataset.max,msg=root.querySelector('.att-msg'),emp=root.querySelector('.att-empty');
 function refresh(){emp.hidden=list.children.length>0;}
 function has(ref){return [].some.call(list.querySelectorAll('input'),function(i){return i.value===ref;});}
 function add(ref,name,thumb){if(has(ref))return;if(list.children.length>=max){msg.textContent='Хамгийн ихдээ '+max+' хавсралт.';return;}
  var li=document.createElement('li');li.className='att-item';
  var inp=document.createElement('input');inp.type='hidden';inp.name=field;inp.value=ref;li.appendChild(inp);
  if(thumb){var im=document.createElement('img');im.src=thumb;im.alt='';li.appendChild(im);}else{var p=document.createElement('span');p.className='att-pdf';p.textContent='PDF';li.appendChild(p);}
  var nm=document.createElement('span');nm.className='att-nm';nm.textContent=name;nm.title=name;li.appendChild(nm);
  var bs=document.createElement('span');bs.className='att-btns';
  [['up','\u2190','Өмнө нь'],['down','\u2192','Дараа нь'],['rm','\u2715','Хасах']].forEach(function(b){var x=document.createElement('button');x.type='button';x.className='sec ib';x.dataset.act=b[0];x.textContent=b[1];x.setAttribute('aria-label',b[2]);bs.appendChild(x);});
  li.appendChild(bs);list.appendChild(li);refresh();}
 list.addEventListener('click',function(e){var b=e.target.closest('[data-act]');if(!b)return;var li=b.closest('li');msg.textContent='';
  if(b.dataset.act==='rm')li.remove();else if(b.dataset.act==='up'&&li.previousElementSibling)list.insertBefore(li,li.previousElementSibling);else if(b.dataset.act==='down'&&li.nextElementSibling)list.insertBefore(li.nextElementSibling,li);refresh();});
 var pick=root.querySelector('[data-pick]');pick.addEventListener('change',function(){var v=pick.value;
  if(v==='*bizpro'){[].forEach.call(pick.querySelectorAll('option[value^="bizpro:"]'),function(o){add(o.value,o.dataset.name,o.dataset.thumb);});}
  else if(v){var o=pick.selectedOptions[0];add(v,o.dataset.name,o.dataset.thumb);}pick.value='';});
 var up=root.querySelector('[data-upload]');up.addEventListener('change',function(){var f=up.files[0];if(!f)return;msg.textContent='Оруулж байна…';
  fetch('/admin/files',{method:'POST',credentials:'same-origin',headers:{'Content-Type':f.type||'application/octet-stream','X-File-Name':encodeURIComponent(f.name)},body:f})
  .then(function(r){return r.json().catch(function(){return {error:r.status===413?'Файл хэт том байна.':'Оруулж чадсангүй ('+r.status+').'};});})
  .then(function(j){up.value='';if(j.error){msg.textContent=j.error;return;}msg.textContent=j.existed?'Энэ файл санд байсан тул түүнийг нэмлээ.':'Оруулсан. Хадгалахаа мартуузай.';
   var thumb=j.kind==='image'?'/admin/files/'+j.id:'';
   document.querySelectorAll('[data-files]').forEach(function(g){if(!g.querySelector('option[value="file:'+j.id+'"]')){var o=document.createElement('option');o.value='file:'+j.id;o.dataset.name=j.name;o.dataset.thumb=thumb;o.textContent=j.name;g.appendChild(o);}});
   add('file:'+j.id,j.name,thumb);})
  .catch(function(){up.value='';msg.textContent='Оруулж чадсангүй.';});});
}`;

function head(title) {
  return `<!doctype html><html lang="mn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#14223B"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Manrope:wght@700;800&display=swap" rel="stylesheet"><title>${esc(title)} · Chipmo бот</title><style>${CSS}</style><script>${JS}</script></head>`;
}

/** Full page with the sidebar (desktop) and bottom tabs (phone). opts: { active, sub, actions, badges, user, menuPage } */
export function layout(title, body, { active = '', sub = '', actions = '', badges = {}, user = null, menuPage = false } = {}) {
  const items = NAV.filter(([, , , , ownerOnly]) => !ownerOnly || user?.role === 'owner').filter(([k]) => k !== 'passkey' || user.id === 0); // passkeys belong to the MCP_SECRET login
  const nav = items.map(([k, href, label, ic]) => `<a href="${href}" class="${k === active ? 'on' : ''}">${ic}<span>${esc(label)}</span>${badges[k] ? `<span class="count">${esc(badges[k])}</span>` : ''}</a>`).join('');
  const TABS = tabKeys(user);
  const tabs = items.filter(([k]) => TABS.includes(k)).map(([k, href, label, ic]) => `<a href="${href}" class="${k === active ? 'on' : ''}">${ic}<span>${esc(label)}</span>${badges[k] ? `<span class="count">${esc(badges[k])}</span>` : ''}</a>`).join('')
    + `<a href="/admin/menu" class="${active === 'menu' || !TABS.includes(active) ? 'on' : ''}">${icon.pages}<span>Цэс</span>${items.some(([k]) => !TABS.includes(k) && badges[k]) ? '<span class="count dot" title="Цэсэнд шинэ зүйл бий"></span>' : ''}</a>`;
  if (menuPage) body = `<div class="card nav" style="padding:8px">${nav}</div>`;
  const who = user ? `<div class="me"><b>${esc(user.name)}</b><span>${user.role === 'owner' ? 'Эзэмшигч' : 'Ажилтан'}</span></div>` : '';
  return `${head(title)}<body><div class="app">
<aside class="side"><div class="brand"><div class="logo">C</div><div><b>Chipmo</b><span>Messenger бот</span></div></div>
<nav class="nav">${nav}</nav>
${who}<div class="foot"><button type="button" class="iconbtn" data-theme-toggle title="Өнгө солих">${icon.moon}</button>
<form class="inline" method="post" action="/admin/logout"><button class="iconbtn" title="Гарах">${icon.out}<span>Гарах</span></button></form></div></aside>
<div class="content"><div class="top"><div><h1>${esc(title)}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
<div class="act">${actions}<button type="button" class="iconbtn only-m" data-theme-toggle title="Өнгө солих">${icon.moon}</button></div></div>
<main>${body}</main></div></div><nav class="tabs-m">${tabs}</nav></body></html>`;
}

export function bare(title, body) {
  return `${head(title)}<body>${body}</body></html>`;
}

export const flash = (q) => (q.ok ? `<div class="flash ok">${icon.check}${esc(q.ok)}</div>` : '') + (q.err ? `<div class="flash err">${esc(q.err)}</div>` : '');

export const empty = (ic, title, text = '') => `<div class="empty">${ic}<b>${esc(title)}</b>${text ? `<span>${esc(text)}</span>` : ''}</div>`;

/** KPI card. delta: { now, before } compares today so far with yesterday at the same time. goodUp: is a rise good? */
export function kpi(label, value, { href = '', now = null, before = null, goodUp = true } = {}) {
  let d = '';
  if (now !== null && before !== null) {
    if (before === 0 && now === 0) d = '<span class="delta neutral">өчигдөртэй адил</span>';
    else if (before === 0) d = `<span class="delta ${goodUp ? 'up' : 'dn'}">${icon.up}өчигдөр энэ үед 0</span>`;
    else {
      const pct = Math.round(((now - before) / before) * 100);
      const cls = pct === 0 ? 'neutral' : (pct > 0) === goodUp ? 'up' : 'dn';
      d = `<span class="delta ${cls}">${pct > 0 ? icon.up : pct < 0 ? icon.down : ''}${pct > 0 ? '+' : ''}${pct}% өчигдрөөс</span>`;
    }
  }
  const inner = `<div class="l">${esc(label)}</div><div class="v">${esc(value)}</div>${d}`;
  return href ? `<a class="kpi" href="${href}">${inner}</a>` : `<div class="kpi">${inner}</div>`;
}

const AV_COLORS = ['#2563eb', '#0e9f6e', '#d97706', '#db2777', '#7c3aed', '#0891b2', '#dc2626', '#4b5563'];
export const avatar = (seed, label) => {
  const n = [...String(seed)].reduce((a, c) => a + c.charCodeAt(0), 0);
  return `<div class="av" style="background:${AV_COLORS[n % AV_COLORS.length]}">${esc(label)}</div>`;
};

/** Grouped bar chart as inline SVG. points: [{ label, title, values: [...] }]. Hover a bar for its value. */
export function barChart(points, names, fmt = (v) => String(v)) {
  const W = 640; const H = 210; const L = 46; const B = 24; const T = 10; const R = 6;
  const max = Math.max(1e-9, ...points.flatMap((p) => p.values));
  const e = 10 ** Math.floor(Math.log10(max));
  const top = [1, 2, 2.5, 5, 10].map((m) => m * e).find((v) => v >= max);
  const slot = (W - L - R) / Math.max(1, points.length);
  const n = names.length; const gap = 2;
  const bw = Math.max(3, Math.min(22, (slot * 0.72 - gap * (n - 1)) / n));
  const y = (v) => T + (H - T - B) * (1 - v / top);
  const grid = [0, top / 2, top].map((v) => `<line class="gl" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v))}</text>`).join('');
  const every = points.length > 10 ? 2 : 1;
  const bars = points.map((p, i) => {
    const cx = L + slot * i + slot / 2; const x0 = cx - (n * bw + (n - 1) * gap) / 2;
    const marks = p.values.map((v, j) => {
      const h = y(0) - y(v); const x = x0 + j * (bw + gap); const r = Math.min(4, bw / 2, h);
      return h > 0 ? `<path class="s${j + 1}" d="M${x},${y(0)}V${y(v) + r}Q${x},${y(v)} ${x + r},${y(v)}H${x + bw - r}Q${x + bw},${y(v)} ${x + bw},${y(v) + r}V${y(0)}Z"/>` : '';
    }).join('');
    const tip = `${p.title}: ${p.values.map((v, j) => `${names[j]} ${fmt(v)}`).join(', ')}`;
    const label = i % every === (points.length - 1) % every ? `<text class="ax" x="${cx}" y="${H - 6}" text-anchor="middle">${esc(p.label)}</text>` : '';
    return `<g class="b"><title>${esc(tip)}</title><rect class="hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${H - T - B}"/>${marks}</g>${label}`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(names.join(', '))}">${grid}${bars}<line class="base" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/></svg>`;
}

export const legend = (names) => `<div class="legend">${names.map((nm, i) => `<span><i style="background:var(--c${i + 1})"></i>${esc(nm)}</span>`).join('')}</div>`;
