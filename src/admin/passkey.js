// Passkeys (Face ID, Touch ID, the device's own lock) for the owner's login, so MCP_SECRET is typed once.
// The browser keeps the private key; the server stores only public keys, in bot_settings. No password or
// fingerprint ever reaches the server. Checks follow WebAuthn level 2, sections 7.1 and 7.2, with attestation
// "none": a passkey can only be added by someone who has just logged in, so its maker proves nothing more.
import crypto from 'node:crypto';

const KEY = 'owner_passkeys';
const TTL = 30 * 60_000; // a login page may stay open this long before its button is pressed
const MAX_KEYS = 10;
const UP = 1; const UV = 4; const AT = 64; // authenticator flags: present, verified (face, finger, code), new key attached
const ALGS = { '-7': 'ec', '-257': 'rsa' }; // ES256 and RS256
const B64 = /^[A-Za-z0-9_-]+$/;

const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
const bytes = (v, max = 4096) => {
  const s = String(v || '');
  if (!s || s.length > max || !B64.test(s)) throw new Error('bad data');
  return Buffer.from(s, 'base64url');
};

/** What to call the device in the list, from its user agent. */
export function deviceName(ua = '') {
  for (const [re, name] of [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Macintosh/, 'Mac'], [/Windows/, 'Windows']]) if (re.test(ua)) return name;
  return 'Төхөөрөмж';
}
/** How that device asks who you are: [its name, "with it"]. */
export const lockName = (ua) => ({
  iPhone: ['Face ID', 'Face ID-гаар'], iPad: ['Face ID', 'Face ID-гаар'], Mac: ['Touch ID', 'Touch ID-гаар'],
  Windows: ['Windows Hello', 'Windows Hello-гоор'], Android: ['Хурууны хээ', 'Хурууны хээгээр'],
}[deviceName(ua)] || ['Төхөөрөмжийн түгжээ', 'Төхөөрөмжийн түгжээгээр']);

/** deps: { store: { getSetting, setSetting }, sessionKey, secret } */
export function createPasskeys({ store, sessionKey, secret }) {
  const mac = (text) => crypto.createHmac('sha256', sessionKey).update(`passkey:${text}`).digest();
  // Every passkey is tied to the secret it was added under: a new MCP_SECRET ends them, like the owner's sessions.
  const tag = mac(`secret:${secret}`).toString('base64url');
  const userId = mac('owner').subarray(0, 16).toString('base64url');
  const used = new Map(); // challenges that already logged someone in, until they run out

  const all = async () => { const v = await store.getSetting(KEY); return Array.isArray(v) ? v : []; };
  const list = async () => (await all()).filter((k) => k.tag === tag);

  // "<expiry, 6 bytes><random, 16 bytes><signature>": signed, so nothing is stored for a page that is only opened.
  const challenge = (purpose) => {
    const head = Buffer.alloc(22);
    head.writeUIntBE(Date.now() + TTL, 0, 6);
    crypto.randomFillSync(head, 6);
    return Buffer.concat([head, mac(`${purpose}:${head.toString('hex')}`)]).toString('base64url');
  };
  const spend = (purpose, value) => {
    const b = bytes(value, 200); const head = b.subarray(0, 22); const now = Date.now();
    for (const [k, exp] of used) if (exp <= now) used.delete(k);
    if (b.length !== 54 || !same(b.subarray(22), mac(`${purpose}:${head.toString('hex')}`))) throw new Error('bad challenge');
    const exp = head.readUIntBE(0, 6); const id = head.toString('hex');
    if (exp <= now || used.has(id)) throw new Error('old challenge');
    return () => used.set(id, exp);
  };

  // The parts both ceremonies share: the right page, the right site, and a person who was verified.
  const checkCommon = (d, type, purpose, origin) => {
    const clientData = bytes(d.clientDataJSON); const authData = bytes(d.authData, 8192);
    const c = JSON.parse(clientData.toString('utf8'));
    if (c.type !== type || c.origin !== origin || c.crossOrigin === true) throw new Error('wrong page');
    const done = spend(purpose, c.challenge);
    if (authData.length < 37 || !same(authData.subarray(0, 32), sha256(new URL(origin).hostname))) throw new Error('wrong site');
    const flags = authData[32];
    if (!(flags & UP) || !(flags & UV)) throw new Error('person not verified');
    return { clientData, authData, flags, count: authData.readUInt32BE(33), done };
  };
  const parse = (raw) => { const d = JSON.parse(String(raw || '')); if (!d || typeof d !== 'object') throw new Error('bad data'); return d; };

  return {
    list,
    challenge,
    userId,
    /** Saves the passkey the browser has just made. Throws when anything does not add up. */
    async add(raw, { origin, device }) {
      const d = parse(raw);
      const { authData, flags, count, done } = checkCommon(d, 'webauthn.create', 'add', origin);
      const id = bytes(d.id, 1400);
      const idLength = authData.length > 55 ? authData.readUInt16BE(53) : 0;
      if (!(flags & AT) || idLength !== id.length || !same(authData.subarray(55, 55 + idLength), id)) throw new Error('wrong passkey id');
      const key = crypto.createPublicKey({ key: bytes(d.publicKey), format: 'der', type: 'spki' });
      if (!ALGS[d.alg] || key.asymmetricKeyType !== ALGS[d.alg]) throw new Error('unknown key type');
      const keys = await list();
      if (keys.some((k) => k.id === d.id)) throw new Error('already added');
      if (keys.length >= MAX_KEYS) throw new Error('too many');
      done();
      await store.setSetting(KEY, [...keys, { id: d.id, publicKey: d.publicKey, count, device, tag, createdAt: new Date().toISOString(), usedAt: null }]);
    },
    /** True only for an unused answer to our own challenge, signed by a saved passkey. Never throws for bad input. */
    async verify(raw, { origin }) {
      let d; let a; let keys; let key;
      try {
        d = parse(raw);
        a = checkCommon(d, 'webauthn.get', 'login', origin);
        keys = await list();
        key = keys.find((k) => k.id === d.id);
        if (!key) return null;
        const pub = crypto.createPublicKey({ key: bytes(key.publicKey), format: 'der', type: 'spki' });
        if (!crypto.verify('sha256', Buffer.concat([a.authData, sha256(a.clientData)]), pub, bytes(d.signature))) return null;
        // A counter that does not move forward means a copied key. Synced passkeys always send 0.
        if ((a.count || key.count) && a.count <= key.count) return null;
      } catch { return null; }
      a.done();
      const now = new Date().toISOString();
      await store.setSetting(KEY, keys.map((k) => (k.id === d.id ? { ...k, count: a.count, usedAt: now } : k)));
      return { device: key.device };
    },
    async remove(id) {
      const keys = await list(); const left = keys.filter((k) => k.id !== id);
      if (left.length === keys.length) return false;
      await store.setSetting(KEY, left);
      return true;
    },
  };
}

// ---------- In the browser ----------
// A press on [data-passkey] asks the device, puts its answer in the form around the button and sends the form.
const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
export const passkeyScript = (opts) => `<script>(function(){
 var o=${json(opts)},b=document.querySelector('[data-passkey]');if(!b)return;
 var f=b.form,m=f.querySelector('[data-passkey-msg]');
 if(!window.PublicKeyCredential){if(o.mode==='get'){var x=document.querySelector('[data-passkey-box]');if(x)x.hidden=true;}else{b.disabled=true;m.textContent='Энэ хөтөч дэмжихгүй байна. Safari эсвэл Chrome-оор нээнэ үү.';}return;}
 function dec(s){s=atob(s.replace(/-/g,'+').replace(/_/g,'/'));var u=new Uint8Array(s.length);for(var i=0;i<s.length;i++)u[i]=s.charCodeAt(i);return u;}
 function enc(a){return btoa(String.fromCharCode.apply(null,new Uint8Array(a))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');}
 b.addEventListener('click',function(){
  m.textContent='';b.disabled=true;
  var p=o.mode==='get'?navigator.credentials.get({publicKey:{challenge:dec(o.challenge),userVerification:'required',timeout:60000}})
   :navigator.credentials.create({publicKey:{challenge:dec(o.challenge),rp:{name:'Chipmo самбар'},user:{id:dec(o.userId),name:'owner',displayName:'Chipmo самбар'},
     pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}],timeout:60000,attestation:'none',
     excludeCredentials:o.known.map(function(id){return {type:'public-key',id:dec(id)};}),
     authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'required',requireResidentKey:true,userVerification:'required'}}});
  p.then(function(c){var r=c.response,d={id:enc(c.rawId),clientDataJSON:enc(r.clientDataJSON)};
   if(o.mode==='get'){d.authData=enc(r.authenticatorData);d.signature=enc(r.signature);}
   else{d.authData=enc(r.getAuthenticatorData());d.publicKey=enc(r.getPublicKey());d.alg=r.getPublicKeyAlgorithm();}
   f.elements.data.value=JSON.stringify(d);f.submit();
  }).catch(function(e){b.disabled=false;
   m.textContent=e.name==='InvalidStateError'?'Энэ төхөөрөмжид аль хэдийн тохируулсан байна.':e.name==='NotAllowedError'?(o.mode==='get'?'Болсонгүй. Дахин дарах, эсвэл доор нууц үгээр нэвтэрнэ үү.':'Болсонгүй. Дахин дарж болно.'):'Энэ төхөөрөмж дээр ажилласангүй.';});
 });
})();</script>`;

// The login form: an empty name becomes "owner" when it is sent, because phones and browsers save and fill a
// password reliably only together with a name. "pk" tells the server that this device could use a passkey.
export const loginFormScript = `<script>(function(){var f=document.getElementById('login'),u=f.elements.username;
 f.addEventListener('submit',function(){if(!u.value.trim())u.value='owner';});
 if(window.PublicKeyCredential&&PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable)PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().then(function(ok){if(ok)f.elements.pk.value='1';},function(){});
})();</script>`;
