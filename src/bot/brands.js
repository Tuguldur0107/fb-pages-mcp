// page_id -> brand. One codebase, two brands; each brand has its own prompt and knowledge folder.
export const BRANDS = {
  chipmo: {
    name: 'Chipmo',
    kbDir: 'kb/chipmo',
    topic: 'RFID шийдэл: Chainway гар уншигч, RFID шошго, принтер, дэлгүүр/агуулахын тооллого, үндсэн хөрөнгийн бүртгэл, ERP интеграц',
    otherBrand: 'entry',
    priceOffer: true, // can send the 11 Bizpro price-offer images
  },
  entry: {
    name: 'Entry Accounting',
    kbDir: 'kb/entry',
    topic: 'нягтлан бодох бүртгэлийн SaaS: журнал бичилт, НӨАТ, e-barimt, eTax, цалин, тайлан, ChatGPT/Claude-тэй холболт',
    otherBrand: 'chipmo',
    priceOffer: false,
  },
};

export const PAGE_BRANDS = {
  '103941191433888': 'chipmo', // Chipmo
  '558961667544694': 'chipmo', // Chipmo2
  '1795593817138172': 'chipmo', // Chipmo3
  '1311047612094128': 'entry', // Entry Accounting
};

export function brandForPage(pageId) {
  const key = PAGE_BRANDS[String(pageId)];
  return key ? { key, ...BRANDS[key] } : null;
}
