// بوت واتساب لمنصة التسويق (Cloudflare Worker)
// - يستقبل رسائل واتساب من Meta (Webhook)
// - يفهم الرسالة بـ Claude ويضيف/يعدّل بنود الخطة في JSONBin
// - يرد بتأكيد فوري، ويعرض الملخص المعلّق لما تضغط زر "اعرض الملخص"
//
// المتغيرات (Secrets) في Cloudflare:
//   WA_TOKEN         توكن دائم من Meta (System User) بصلاحية whatsapp_business_messaging
//   WA_PHONE_ID      Phone number ID للرقم الجديد
//   WA_WABA_ID       معرّف حساب واتساب (WABA) اللي فيه الرقم
//   WA_VERIFY_TOKEN  أي كلمة تختارها، تكتبها نفسها في إعداد الـ Webhook في Meta
//   WA_APP_SECRET    App Secret لتطبيق Meta (للتحقق أن الطلب جاي من Meta فعلًا)
//   WA_ALLOWED       الأرقام المسموح لها تكلم البوت، مفصولة بفواصل، بصيغة 9665XXXXXXXX
//   JSONBIN_KEY      مفتاح JSONBin (نفس مفتاح المنصة)
//   ANTHROPIC_KEY    مفتاح Claude API (أو بدلًا منه OPENAI_KEY + اختياري OPENAI_MODEL)
//   CLAUDE_MODEL     (اختياري) الافتراضي claude-haiku-5-5

const BIN = '6ad77431ac6210605a426c45';
const BIN_URL = 'https://api.jsonbin.io/v3/b/' + BIN;
const TZ = 'Asia/Riyadh';
const DEFAULT_BRANDS = [
  { id: 'karazah', label: 'كرزة', subs: [] },
  { id: 'cloud', label: 'المطاعم السحابية', subs: ['لوزية', 'صندويشة زمان', 'شهبار', 'ورق عنب عبلة', 'شهرزاد', 'ميسور'] },
  { id: 'shahan', label: 'شاهان', subs: [] },
];
const STATUS = { todo: 'مخطط', wip: 'جاري', done: 'مكتمل' };
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
const ymd = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
const weekday = d => new Intl.DateTimeFormat('ar-SA', { timeZone: TZ, weekday: 'long' }).format(d);

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'GET') {
      // تحقق Meta من الـ Webhook
      if (url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === env.WA_VERIFY_TOKEN)
        return new Response(url.searchParams.get('hub.challenge') || '', { status: 200 });
      // إعداد لمرة وحدة: يشترك التطبيق في حساب الواتساب حتى توصله الرسائل
      // افتح: <رابط الـ Worker>/setup?key=<WA_VERIFY_TOKEN>
      if (url.pathname === '/setup' && env.WA_VERIFY_TOKEN && url.searchParams.get('key') === env.WA_VERIFY_TOKEN) {
        const h = { Authorization: 'Bearer ' + env.WA_TOKEN };
        const sub = await fetch(`https://graph.facebook.com/v21.0/${env.WA_WABA_ID}/subscribed_apps`, { method: 'POST', headers: h });
        const ph = await fetch(`https://graph.facebook.com/v21.0/${env.WA_PHONE_ID}?fields=display_phone_number,verified_name,code_verification_status,platform_type,status`, { headers: h });
        // فحص: وش الصلاحيات والحسابات اللي يشوفها المفتاح (بدون عرض المفتاح نفسه)
        const g = async p => { const r = await fetch('https://graph.facebook.com/v21.0/' + p, { headers: h }); return r.status + ' ' + (await r.text()).slice(0, 1500) };
        let scopes = '';
        try {
          const d = await fetch(`https://graph.facebook.com/v21.0/debug_token?input_token=${encodeURIComponent(env.WA_TOKEN)}`, { headers: h });
          const j = await d.json(); const x = j.data || j;
          scopes = JSON.stringify({ app_id: x.app_id, type: x.type, valid: x.is_valid, expires: x.expires_at, scopes: x.scopes, granular: (x.granular_scopes || []).map(s => ({ scope: s.scope, targets: s.target_ids })), error: j.error && j.error.message });
        } catch (e) { scopes = 'debug_token failed: ' + e.message }
        const out = [
          'subscribe: ' + sub.status + ' ' + (await sub.text()),
          'phone: ' + ph.status + ' ' + (await ph.text()),
          'token: ' + scopes,
          'me: ' + await g('me?fields=id,name'),
          'waba: ' + await g(`${env.WA_WABA_ID}?fields=id,name,owner_business_info`),
          'waba_apps: ' + await g(`${env.WA_WABA_ID}/subscribed_apps`),
          'waba_phones: ' + await g(`${env.WA_WABA_ID}/phone_numbers?fields=id,display_phone_number`),
        ];
        return new Response(out.join('\n\n'), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
      return new Response('ok');
    }
    if (req.method !== 'POST') return new Response('method', { status: 405 });
    const raw = await req.text();
    if (!(await validSig(raw, req.headers.get('x-hub-signature-256'), env.WA_APP_SECRET))) return new Response('bad sig', { status: 401 });
    let body; try { body = JSON.parse(raw) } catch { return new Response('bad json', { status: 400 }) }
    const msgs = [];
    for (const e of body.entry || []) for (const c of e.changes || []) for (const m of (c.value && c.value.messages) || []) msgs.push(m);
    if (msgs.length) ctx.waitUntil(handleAll(msgs, env).catch(err => console.error('handle', err && err.stack || err)));
    return new Response('ok'); // نرد على Meta فورًا حتى ما تعيد الإرسال
  },
};

async function validSig(raw, header, secret) {
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw));
  const hex = [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
  const want = header.slice(7);
  if (want.length !== hex.length) return false;
  let diff = 0; for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

async function handleAll(msgs, env) {
  const allowed = String(env.WA_ALLOWED || '').split(',').map(s => s.replace(/\D/g, '')).filter(Boolean);
  for (const m of msgs) {
    const from = String(m.from || '');
    if (!allowed.includes(from)) { console.log('ignored sender', from); continue }
    await handleOne(m, from, env);
  }
}

async function loadDB(env) {
  const r = await fetch(BIN_URL + '/latest', { headers: { 'X-Master-Key': env.JSONBIN_KEY } });
  if (!r.ok) throw new Error('JSONBin HTTP ' + r.status);
  const DB = (await r.json()).record || {};
  DB.brands = DB.brands || {}; DB.sharedPlans = DB.sharedPlans || [];
  DB.wa = DB.wa || {}; DB.wa.seen = DB.wa.seen || {}; DB.wa.pending = DB.wa.pending || {}; DB.wa.hist = DB.wa.hist || {}; DB.wa.done = DB.wa.done || [];
  return DB;
}
async function saveDB(env, DB) {
  DB._rev = Date.now();
  const r = await fetch(BIN_URL, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Master-Key': env.JSONBIN_KEY }, body: JSON.stringify(DB) });
  if (!r.ok) throw new Error('JSONBin PUT HTTP ' + r.status);
}

export async function sendText(env, to, text) {
  const parts = chunk(text, 3800);
  for (const p of parts) {
    const r = await fetch(`https://graph.facebook.com/v21.0/${env.WA_PHONE_ID}/messages`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + env.WA_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: p, preview_url: false } }),
    });
    if (!r.ok) console.error('WA send', r.status, await r.text());
  }
}
function chunk(s, n) { const out = []; let cur = ''; for (const line of String(s).split('\n')) { if ((cur + '\n' + line).length > n && cur) { out.push(cur); cur = line } else cur = cur ? cur + '\n' + line : line } if (cur) out.push(cur); return out }

async function handleOne(m, from, env) {
  const DB = await loadDB(env);
  if (DB.wa.done.includes(m.id)) return; // رسالة مكررة من Meta
  DB.wa.done = [m.id, ...DB.wa.done].slice(0, 60);
  DB.wa.seen[from] = Date.now();

  // زر "اعرض الملخص" من رسالة القالب
  const btn = (m.button && (m.button.payload || m.button.text)) || (m.interactive && m.interactive.button_reply && (m.interactive.button_reply.id || m.interactive.button_reply.title));
  let text = m.type === 'text' ? (m.text && m.text.body || '') : '';
  if (btn || /^\s*(اعرض|عرض)\s*(الملخص)?\s*$/.test(text)) {
    const pend = DB.wa.pending[from] || [];
    delete DB.wa.pending[from];
    await saveDB(env, DB);
    if (pend.length) { for (const t of pend) await sendText(env, from, t) }
    else await sendText(env, from, 'ما فيه ملخص معلّق الحين. أرسل "وش عندي اليوم" وأعطيك الوضع.');
    return;
  }
  // أي رسالة تفتح نافذة الـ 24 ساعة: نرسل الملخص المعلّق أول (مجاني)
  const pend = DB.wa.pending[from] || [];
  if (pend.length) {
    delete DB.wa.pending[from];
    await saveDB(env, DB);
    for (const t of pend) await sendText(env, from, t);
    // تحية بس؟ يكفي الملخص
    if (!text.trim() || /^\s*(صباح|مساء|السلام|سلام|هلا|اهلا|أهلا|مرحبا|هاي|hi|hello|ملخص|الملخص)[\s\S]{0,25}$/i.test(text)) return;
  }
  if (!text.trim()) { await saveDB(env, DB); await sendText(env, from, 'حاليًا أفهم الرسائل النصية فقط ✍️'); return }

  const brands = (DB.brandList && DB.brandList.length) ? DB.brandList : DEFAULT_BRANDS;
  const today = ymd(new Date());
  const items = listItems(DB, brands, today);
  const hist = DB.wa.hist[from] || [];
  let plan;
  try { plan = await askClaude(env, { today, day: weekday(new Date()), brands, items, hist, text }) }
  catch (e) { await saveDB(env, DB); await sendText(env, from, 'صار خطأ في فهم الرسالة، جرّب مرة ثانية.\n(' + e.message + ')'); return }

  const done = applyActions(DB, brands, plan.actions || [], from);
  DB.wa.hist[from] = [...hist, { u: text }, { a: plan.reply || '' }].slice(-8);
  await saveDB(env, DB);
  let reply = plan.reply || '';
  if (done.errors.length) reply += '\n\n⚠️ ' + done.errors.join('\n⚠️ ');
  await sendText(env, from, reply.trim() || 'تم ✅');
}

function listItems(DB, brands, today) {
  const back = shift(today, -90), ahead = shift(today, 180), out = [];
  const keep = p => p.status !== 'done' || (p.end || p.due || '') >= back;
  const inRange = p => { const s = p.prep || p.due || '', e = p.end || p.due || ''; return (!s || s <= ahead) && (!e || e >= back) };
  for (const b of brands) for (const p of ((DB.brands[b.id] || {}).plans || [])) if (keep(p) && inRange(p)) out.push({ id: p.id, brand: b.id, sub: p.sub || '', title: p.title, prep: p.prep || '', due: p.due || '', end: p.end || '', status: p.status || 'todo', owner: p.owner || '', notes: p.notes || '' });
  for (const p of DB.sharedPlans) if (keep(p) && inRange(p)) out.push({ id: p.id, brand: 'shared', title: p.title, prep: p.prep || '', due: p.due || '', end: p.end || '', status: p.status || 'todo', owner: p.owner || '' });
  return out;
}
function shift(s, n) { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

const TOOL = {
  name: 'apply',
  description: 'نفّذ التعديلات المطلوبة على خطة التسويق ورد على المستخدم.',
  input_schema: {
    type: 'object',
    properties: {
      actions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['add', 'update'] },
            id: { type: 'string', description: 'معرّف البند الموجود (للتعديل فقط)' },
            brand: { type: 'string', description: 'معرّف البراند (للإضافة): karazah أو cloud أو shahan أو shared للخطة المشتركة' },
            sub: { type: 'string', description: 'المطعم الفرعي داخل المطاعم السحابية، مثل لوزية' },
            title: { type: 'string' },
            prep: { type: 'string', description: 'بداية التحضير YYYY-MM-DD' },
            due: { type: 'string', description: 'بداية التنفيذ YYYY-MM-DD' },
            end: { type: 'string', description: 'نهاية التنفيذ YYYY-MM-DD' },
            status: { type: 'string', enum: ['todo', 'wip', 'done'] },
            owner: { type: 'string' },
            notes: { type: 'string' },
          },
          required: ['op'],
        },
      },
      reply: { type: 'string', description: 'الرد على المستخدم بالعربي، قصير وواضح، بصيغة واتساب (بدون Markdown عناوين)' },
    },
    required: ['actions', 'reply'],
  },
};

async function askClaude(env, { today, day, brands, items, hist, text }) {
  const sys = `أنت مساعد مهام لفريق تسويق مطاعم في الرياض، تتواصل عبر واتساب بالعربي (لهجة سعودية بسيطة).
اليوم ${day} ${today} (توقيت الرياض).
البراندات: ${brands.map(b => `${b.id} = ${b.label}${b.subs && b.subs.length ? ' (فروع: ' + b.subs.join('، ') + ')' : ''}`).join(' | ')} | shared = الخطة المشتركة لكل البراندات.
الحالات: todo = مخطط، wip = جاري، done = مكتمل.

البنود الحالية (JSON):
${JSON.stringify(items)}

القواعد:
- لإضافة مهمة: op=add مع brand وtitle، وحوّل أي تاريخ مذكور إلى YYYY-MM-DD (مثل "الأحد الجاي" أو "٧ ديسمبر"). يوم واحد فقط → due وend نفس اليوم. الحالة الافتراضية todo.
- إذا ذكر اسم مطعم سحابي (لوزية، شهبار...) فالبراند cloud والـ sub اسم المطعم.
- لتغيير الحالة أو التعديل: op=update مع id البند المطابق من القائمة، وأرسل الحقول المتغيرة فقط. "خلصت/تم/انتهيت" = done، "بديت/شغال عليها" = wip.
- إذا الرسالة غامضة (ما تعرف البراند، أو أكثر من بند يطابق) لا تنفذ شي، واسأل سؤال واحد قصير في reply.
- إذا كان سؤال (وش عندي اليوم/الأسبوع، وش المتأخر) لا تنفذ شي، وجاوب من القائمة في reply باختصار مع التواريخ.
- الحذف غير مسموح من الواتساب؛ قل له يحذف من المنصة.
- في reply أكّد بالضبط وش سويت: اسم البند، البراند، التواريخ، الحالة. استخدم إيموجي بسيط (✅ 🆕 🔄).`;
  const messages = [];
  for (const h of hist) messages.push(h.u != null ? { role: 'user', content: h.u } : { role: 'assistant', content: h.a || '...' });
  // لازم تبدأ المحادثة بـ user وتتناوب
  while (messages.length && messages[0].role !== 'user') messages.shift();
  messages.push({ role: 'user', content: text });
  // بديل: OpenAI لو ما فيه مفتاح Claude
  if (!env.ANTHROPIC_KEY && env.OPENAI_KEY) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.OPENAI_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: env.OPENAI_MODEL || 'gpt-4o-mini',
        messages: [{ role: 'system', content: sys }, ...messages],
        tools: [{ type: 'function', function: { name: TOOL.name, description: TOOL.description, parameters: TOOL.input_schema } }],
        tool_choice: { type: 'function', function: { name: TOOL.name } },
      }),
    });
    if (!r.ok) throw new Error('OpenAI HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
    const j = await r.json();
    const call = j.choices && j.choices[0] && j.choices[0].message && (j.choices[0].message.tool_calls || [])[0];
    if (!call) throw new Error('no tool call');
    return JSON.parse(call.function.arguments);
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: env.CLAUDE_MODEL || 'claude-haiku-5-5', max_tokens: 1500, system: sys, tools: [TOOL], tool_choice: { type: 'tool', name: 'apply' }, messages }),
  });
  if (!r.ok) throw new Error('Claude HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  const t = (j.content || []).find(c => c.type === 'tool_use');
  if (!t) throw new Error('no tool_use');
  return t.input;
}

function applyActions(DB, brands, actions, from) {
  const errors = [], ok = [];
  const isDate = s => !s || /^\d{4}-\d{2}-\d{2}$/.test(s);
  const log = t => { DB.log = DB.log || []; DB.log.unshift({ ts: Date.now(), u: 'واتساب ' + from.slice(-4), t }); DB.log = DB.log.slice(0, 200) };
  const label = id => id === 'shared' ? 'كل البراندات' : ((brands.find(b => b.id === id) || {}).label || id);
  for (const a of actions) {
    for (const k of ['prep', 'due', 'end']) if (!isDate(a[k])) { errors.push('تاريخ غير مفهوم: ' + a[k]); a[k] = undefined }
    if (a.op === 'add') {
      if (!a.title || !a.brand || (a.brand !== 'shared' && !brands.some(b => b.id === a.brand))) { errors.push('ما قدرت أضيف بند ناقص (البراند أو العنوان)'); continue }
      const o = { id: uid(), title: a.title.trim(), due: a.due || '', end: a.end || a.due || '', prep: a.prep || '', status: a.status || 'todo', owner: a.owner || '', notes: a.notes || '' };
      if (a.sub) o.sub = a.sub;
      if (a.brand === 'shared') DB.sharedPlans.push(o);
      else { const B = DB.brands[a.brand] = DB.brands[a.brand] || { plans: [], campaigns: [], posts: [] }; B.plans = B.plans || []; B.plans.push(o) }
      log('إضافة بند (واتساب): ' + o.title + ' (' + label(a.brand) + ')'); ok.push(o.id);
    } else if (a.op === 'update') {
      let found = null, where = '';
      for (const [bid, B] of Object.entries(DB.brands)) { const p = (B.plans || []).find(x => x.id === a.id); if (p) { found = p; where = bid; break } }
      if (!found) { const p = DB.sharedPlans.find(x => x.id === a.id); if (p) { found = p; where = 'shared' } }
      if (!found) { errors.push('ما لقيت البند المطلوب تعديله'); continue }
      for (const k of ['title', 'sub', 'prep', 'due', 'end', 'status', 'owner', 'notes']) if (a[k] !== undefined && a[k] !== null && a[k] !== '') found[k] = a[k];
      log('تعديل بند (واتساب): ' + found.title + (a.status ? ' ← ' + STATUS[a.status] : '') + ' (' + label(where) + ')'); ok.push(found.id);
    }
  }
  return { ok, errors };
}
