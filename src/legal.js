// Public policy pages required by Meta for app publishing / App Review.
// Covers the Messenger assistant on the Chipmo and Entry Accounting Facebook Pages.

const CONTACT_EMAIL = process.env.PRIVACY_CONTACT_EMAIL || 'info@chipmo.mn';
const COMPANY = 'Хос Хас технологи ХХК (Hos Khas Technology LLC)';
const UPDATED = '2026-12-16';

const shell = (title, body) => `<!doctype html><html lang="mn"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;color:#1c1e21}
h2{margin-top:32px}hr{margin:40px 0;border:0;border-top:1px solid #dddfe2}.muted{color:#65676b;font-size:14px}</style>
${body}<p class="muted">Updated ${UPDATED}</p></html>`;

const privacyMn = `
<h1>Нууцлалын бодлого</h1>
<p>Энэ бодлого нь ${COMPANY}-ийн Chipmo болон Entry Accounting Facebook пэйжийн Messenger туслах (AI чатбот)-д хамаарна.</p>
<h2>Ямар мэдээлэл цуглуулдаг вэ</h2>
<ul>
<li>Facebook-ийн өгдөг пэйжид зориулсан хэрэглэгчийн ID (PSID).</li>
<li>Таны пэйж рүү бичсэн мессежүүд болон бидний хариулт.</li>
<li>Таны өөрөө сайн дураараа өгсөн нэр, утас, байгууллагын нэр, сонирхсон бүтээгдэхүүн.</li>
</ul>
<p>Бид таны Facebook профайл, найз нөхөд, бусад мэдээллийг авдаггүй.</p>
<h2>Юунд ашигладаг вэ</h2>
<ul>
<li>Таны асуултад хариулах, үнийн санал илгээх.</li>
<li>Хэрэв та хүсвэл манай ажилтан тантай холбогдох.</li>
</ul>
<p>Мэдээллийг зар сурталчилгаанд ашиглахгүй, гуравдагч этгээдэд худалдахгүй.</p>
<h2>Хэнтэй хуваалцдаг вэ</h2>
<ul>
<li>Anthropic: мессежийн хариуг AI-аар бэлдэхэд мессежийн текст дамжина.</li>
<li>Railway: сервер, өгөгдлийн сан байрладаг.</li>
<li>Telegram: таны үлдээсэн холбоо барих мэдээллийг манай ажилтнуудад мэдэгдэх.</li>
</ul>
<h2>Хадгалах хугацаа, устгах</h2>
<p>Чатын түүх, холбоо барих мэдээллийг үйлчилгээ үзүүлэхэд шаардлагатай хугацаанд хадгална. Устгуулах бол пэйж рүү "Миний мэдээллийг устга" гэж бичих эсвэл ${CONTACT_EMAIL} хаягаар хүсэлт илгээнэ үү. 30 хоногийн дотор устгана. Дэлгэрэнгүй: <a href="/data-deletion">өгөгдөл устгах заавар</a>.</p>
<h2>Холбоо барих</h2>
<p>${COMPANY}, Улаанбаатар, Монгол Улс. И-мэйл: ${CONTACT_EMAIL}</p>`;

const privacyEn = `
<h1>Privacy Policy</h1>
<p>This policy covers the Messenger assistant (an AI chatbot) on the Chipmo and Entry Accounting Facebook Pages, operated by ${COMPANY}, Ulaanbaatar, Mongolia.</p>
<h2>What we collect</h2>
<ul>
<li>The page-scoped user ID (PSID) that Facebook provides.</li>
<li>Messages you send to the Page and our replies.</li>
<li>Contact details you choose to give us (name, phone, company, product interest).</li>
</ul>
<p>We do not access your Facebook profile, friends or any other Facebook data.</p>
<h2>How we use it</h2>
<ul>
<li>To answer your questions and send price offers you ask for.</li>
<li>To let our staff contact you when you request it.</li>
</ul>
<p>We do not use this data for advertising and we never sell it.</p>
<h2>Service providers</h2>
<ul>
<li>Anthropic, to generate replies (message text is processed by its AI models).</li>
<li>Railway, which hosts our server and database.</li>
<li>Telegram, to notify our staff about contact details you leave.</li>
</ul>
<h2>Retention and deletion</h2>
<p>We keep conversation history and contact details only as long as needed to serve you. To have your data deleted, message the Page "Delete my data" or email ${CONTACT_EMAIL}. We delete it within 30 days. See <a href="/data-deletion">data deletion instructions</a>.</p>
<h2>Contact</h2>
<p>${COMPANY}, Ulaanbaatar, Mongolia. Email: ${CONTACT_EMAIL}</p>`;

const deletion = `
<h1>Өгөгдөл устгах заавар / Data deletion instructions</h1>
<p>Chipmo эсвэл Entry Accounting пэйжийн Messenger туслахад хадгалагдсан өөрийн мэдээллийг устгуулах бол:</p>
<ol>
<li>Пэйж рүү Messenger-ээр "Миний мэдээллийг устга" гэж бичнэ, эсвэл</li>
<li>${CONTACT_EMAIL} хаяг руу пэйжийн нэр, Facebook дээрх нэрээ бичиж и-мэйл илгээнэ.</li>
</ol>
<p>Бид таны чатын түүх, холбоо барих мэдээллийг 30 хоногийн дотор устгаж, хариу мэдэгдэнэ.</p>
<hr>
<p>To delete the data the Messenger assistant on the Chipmo or Entry Accounting Page holds about you:</p>
<ol>
<li>Send the Page the message "Delete my data", or</li>
<li>Email ${CONTACT_EMAIL} with the Page name and your Facebook name.</li>
</ol>
<p>We delete your conversation history and contact details within 30 days and confirm when done.</p>`;

const terms = `
<h1>Үйлчилгээний нөхцөл / Terms of Service</h1>
<p>Chipmo болон Entry Accounting пэйжийн Messenger туслах нь AI бөгөөд мэдээллийн зорилготой. Үнэ, нөхцөлийг эцэслэн баталгаажуулахдаа манай ажилтан албан ёсны үнийн санал илгээнэ.</p>
<p>The Messenger assistant on the Chipmo and Entry Accounting Pages is an AI and is provided for information. Prices and terms are final only once our staff confirm them in a formal offer. Use of the assistant is also subject to Meta's terms. Questions: ${CONTACT_EMAIL}.</p>`;

export function mountLegal(app) {
  app.get('/privacy', (_req, res) => res.type('html').send(shell('Privacy Policy', privacyMn + '<hr>' + privacyEn)));
  app.get('/data-deletion', (_req, res) => res.type('html').send(shell('Data deletion', deletion)));
  app.get('/terms', (_req, res) => res.type('html').send(shell('Terms of Service', terms)));
}
