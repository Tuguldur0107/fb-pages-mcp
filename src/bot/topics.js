// Single images the bot can send by topic (send_images tool), next to the full 11-image price offer.
import path from 'node:path';
import { bizproPath } from './attachments.js';

export const MAX_TOPIC_IMAGES = 4; // per reply

// bizpro: page of the price offer; file: another image under assets/.
export const IMAGE_TOPICS = {
  package_start: { label: 'Эхлэл багц', bizpro: 8 },
  package_standard: { label: 'Стандарт багц', bizpro: 9 },
  package_full: { label: 'Бүрэн багц', bizpro: 10 },
  package_compare: { label: 'Багцын харьцуулалт', bizpro: 11 },
  software: { label: 'Программ, түнш системүүд', bizpro: 2 },
  printing_service: { label: 'Шошго хэвлэх, наах үйлчилгээ', bizpro: 3 },
  tags: { label: 'RFID шошго', bizpro: 4 },
  printers: { label: 'RFID принтер', bizpro: 5 },
  handhelds: { label: 'Гар уншигч', bizpro: 6 },
  checkout_gate: { label: 'Касс, хаалга, хүн тоологч', bizpro: 7 },
  customers: { label: 'Харилцагч байгууллагууд', file: 'info/chipmo-harilcagchid.png' },
};

export const topicPath = (assetsDir, key) => {
  const t = IMAGE_TOPICS[key];
  return t.bizpro ? bizproPath(assetsDir, t.bizpro) : path.join(assetsDir, t.file);
};

/**
 * Known topics from the model's send_images calls, in order, without repeats, at most MAX_TOPIC_IMAGES.
 * alreadySent: refs ("bizpro:N") going out in the same reply, so a page is not sent twice.
 */
export function pickTopics(actions, alreadySent = []) {
  const asked = actions.filter((a) => a.name === 'send_images').flatMap((a) => [a.input?.topics ?? []].flat().map(String));
  return [...new Set(asked)]
    .filter((k) => Object.hasOwn(IMAGE_TOPICS, k) && !alreadySent.includes(`bizpro:${IMAGE_TOPICS[k].bizpro}`))
    .slice(0, MAX_TOPIC_IMAGES);
}

export const topicMarker = (keys) => `[Зураг илгээсэн: ${keys.map((k) => IMAGE_TOPICS[k].label).join(', ')}]`;

// Names that mark a reply as the partner list or the customer list.
const NAMED = {
  software: ['SmartERP', 'Odoo', 'SAP', 'Artlab', 'BizPro ERP'],
  customers: ['BTF', 'Naran Lifestyle', 'DUMUN', 'Цэмбэгэр', 'NISKO', 'Glory Kids', 'Noyon', 'TONOT', 'Mobicom', 'EVSEG', 'Premier Group'],
};
const PACKAGE_ASKED = { package_start: /эхлэл\s+багц/iu, package_standard: /стандарт\s+багц/iu, package_full: /бүрэн\s+багц/iu };

/**
 * The model sometimes answers in words and forgets send_images. Topics that plainly belong to the turn:
 * a package the customer names, or a reply that lists 3 or more partner systems or customers.
 */
export function impliedTopics(question, reply) {
  const asked = Object.keys(PACKAGE_ASKED).filter((k) => PACKAGE_ASKED[k].test(question || ''));
  const named = Object.keys(NAMED).filter((k) => NAMED[k].filter((n) => (reply || '').includes(n)).length >= 3);
  return [...asked, ...named].slice(0, MAX_TOPIC_IMAGES);
}
