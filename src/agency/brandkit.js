// Visual brand kits for the content studio (posters, captions). Separate from src/bot/brands.js,
// which holds the Messenger bot's knowledge settings; both key brands by the same names.
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
export const BRAND_ASSETS = path.join(ROOT, 'assets/brand');
export const FONT_DIR = path.join(ROOT, 'assets/fonts');
export const PRODUCT_DIR = path.join(ROOT, 'assets/products');
// Chipmo product photos (white background) usable on posters without generating an image.
export const PRODUCTS = {
  c5: 'Chainway C5 гар уншигч', c72: 'Chainway C72 гар уншигч', r6: 'Chainway R6 гар уншигч', r3: 'Chainway R3 ширээний уншигч',
  sr160: 'SR160 кассын уншигч', ura4: 'URA4 суурин уншигч', zd621: 'Zebra ZD621 принтер', zt411: 'Zebra ZT411 принтер',
  tag_basic: 'Энгийн RFID шошго', tag_antimetal: 'Анти-метал шошго', tag_liquid: 'Шингэнд тэсвэртэй шошго', tag_metalcase: 'Анти-метал case-тэй шошго', tag_wash: 'Угаалгын шошго',
};

export const BRAND_KITS = {
  chipmo: {
    key: 'chipmo',
    name: 'Chipmo',
    pageIds: ['103941191433888'],
    colors: {
      primary: '#14223B', // navy
      primary2: '#243452',
      accent: '#E68425', // orange
      paper: '#F5F2ED', // cream
      ink: '#283040',
      muted: '#68707E',
      onPrimary: '#FFFFFF',
    },
    logo: 'chipmo-logo.png',
    logoOnDark: 'chipmo-logo-white.png',
    wordmark: 'Chipmo',
    tagline: 'RFID ба IoT шийдэл',
    contact: '8808 1938 · 8803 2713 · chipmo.mn',
    voice: 'Итгэлтэй, мэргэжлийн, энгийн үгтэй. Тооллого, хөрөнгийн бүртгэлийн цаг хэмнэлт, алдаа багасгалтыг тоогоор харуулна. Хэт сурталчилгааны үг, анхаарлын тэмдэг олон хэрэглэхгүй.',
    audience: 'Жижиглэн худалдаа, агуулах, үндсэн хөрөнгө ихтэй байгууллага, эмнэлэг, архивын удирдлага ба нягтлан',
  },
  entry: {
    key: 'entry',
    name: 'Entry Accounting',
    pageIds: ['1311047612094128'],
    // From the Entry Design System (entry-landing src/styles/site-tokens.css): the app's dark theme
    // (ink #0D0D10…#303039) with the violet brand accent #A78BFA; the logo is src/app/icon.svg.
    colors: {
      primary: '#131318', // ink-900, dark background
      primary2: '#25252D', // ink-800
      accent: '#A78BFA', // violet, dark-mode brand
      onAccent: '#131318', // dark text on violet (white on violet is too faint)
      paper: '#F6F7F9',
      ink: '#1B1D24',
      muted: '#6B7080',
      onPrimary: '#FFFFFF',
    },
    logo: 'entry-logo.png',
    logoOnDark: 'entry-logo.png',
    wordmark: 'Entry',
    tagline: 'AI нягтлан бодох бүртгэл',
    contact: 'entry.mn',
    voice: 'Ойлгомжтой, тусч, нягтлангийн өдөр тутмын ажлыг хөнгөлөх өнцгөөс. Татварын хугацаа, e-barimt, eTax зэрэг бодит нөхцөлтэй холбоно.',
    audience: 'Монголын ЖДҮ-ийн нягтлан, захирал, бие даасан нягтлан',
  },
};

export function brandKit(key) {
  const k = BRAND_KITS[String(key || '').toLowerCase()];
  if (!k) throw new Error(`Unknown brand "${key}". Use one of: ${Object.keys(BRAND_KITS).join(', ')}`);
  return k;
}

export function brandKitForPage(pageId) {
  return Object.values(BRAND_KITS).find((b) => b.pageIds.includes(String(pageId))) || null;
}
