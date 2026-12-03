// إشعارات واتساب (تُستدعى من notify.js في GitHub Actions)
// - لو الرقم كلّم البوت خلال آخر 23 ساعة: نرسل النص كامل مباشرة (مجاني)
// - غير كذا: ميتا تمنع الرسائل الحرة، فنخزن الملخص في DB.wa.pending،
//   والبوت يرسله أول ما ترسل له أي رسالة (مثل "صباح الخير").
//   (اختياري: لو ضبطت WA_TEMPLATE وعندك طريقة دفع في ميتا، يرسل قالب تنبيه بدل الانتظار)
// Secrets: WA_TOKEN, WA_PHONE_ID, WA_TO (أرقام مفصولة بفواصل), WA_TEMPLATE (اختياري), WA_TEMPLATE_LANG (افتراضي ar)

const fmt = (n, d = 0) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: d });
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) };
const WINDOW = 23 * 3600 * 1000;

function digestText(col, stats, today) {
  const L = [];
  const box = (title, b) => {
    if (!b.now.length && !b.soon.length && !b.alerts.length) return;
    L.push('', '*' + title + '*');
    b.alerts.forEach(e => L.push(e.icon + ' ' + e.text));
    b.now.forEach(e => L.push(e.icon + ' ' + e.text));
    b.soon.forEach(e => L.push(e.icon + ' ' + e.text + ' (' + e.date + ')'));
  };
  box('كل البراندات (الخطة السنوية)', col.shared);
  Object.values(col.out).forEach(b => box(b.label, b));
  const ads = stats ? Object.entries(stats.res).filter(([, a]) => a.y.spend || a.m.spend) : [];
  if (ads.length) {
    L.push('', '*📊 الحملات الإعلانية*');
    ads.forEach(([id, a]) => {
      const name = col.out[id] ? col.out[id].label : id;
      L.push(`${name}: أمس صرف ${fmt(a.y.spend)} · نقرات ${fmt(a.y.clk)} | الشهر صرف ${fmt(a.m.spend)}`);
      Object.entries(a.y.camps).filter(x => x[1].spend > 0).sort((p, q) => q[1].spend - p[1].spend).slice(0, 3)
        .forEach(([n, c]) => L.push(`  • ${n}: ${fmt(c.spend)}`));
    });
    if (stats.notes.length) L.push('ملاحظة: ' + stats.notes.join(' | '));
  }
  if (!L.length) return null;
  return `☀️ *ملخص منصة التسويق — ${today}*\n` + L.join('\n') + '\n\nhttps://brandkuzama-droid.github.io/marketing-hub/';
}

function budgetText(col) {
  const L = [];
  Object.values(col.out).forEach(b => b.alerts.filter(a => a.icon === '⛔' || a.icon === '⚠️').forEach(a => L.push(a.icon + ' ' + b.label + ' — ' + a.text)));
  return L.length ? '🚨 *تنبيه الميزانية*\n' + L.join('\n') : null;
}

function weeklyText(DB, today, ads) {
  const brands = (DB.brandList && DB.brandList.length) ? DB.brandList : [];
  const from = addDays(today, -7), to = addDays(today, -1), nextTo = addDays(today, 6);
  const shared = DB.sharedPlans || [];
  const up = plans => plans.filter(p => (p.due && p.due >= today && p.due <= nextTo) || (p.prep && p.prep >= today && p.prep <= nextTo));
  const L = [`📅 *التقرير الأسبوعي — ${from} إلى ${to}*`];
  brands.forEach(b => {
    const B = (DB.brands || {})[b.id] || {}, a = ads && ads.res[b.id], all = (B.plans || []).concat(shared);
    const doneWk = all.filter(p => p.status === 'done' && (p.end || p.due) >= from && (p.end || p.due) <= to).length;
    const late = all.filter(p => p.status !== 'done' && (p.end || p.due) && (p.end || p.due) < today && (p.end || p.due) >= addDays(today, -60)).length;
    const u = up(B.plans || []);
    if (!a && !doneWk && !late && !u.length) return;
    L.push('', '*' + b.label + '*');
    if (a) L.push(`صرف الأسبوع ${fmt(a.spend)} · ظهور ${fmt(a.imp)} · نقرات ${fmt(a.clk)}${a.imp ? ' · CTR ' + fmt(a.clk / a.imp * 100, 2) + '%' : ''}`);
    L.push(`✅ اكتمل: ${doneWk}${late ? ' · ⏰ متأخر: ' + late : ''}`);
    u.forEach(p => L.push(`🚀 ${p.title} (${p.due || p.prep})`));
  });
  const su = up(shared);
  if (su.length) { L.push('', '*الخطة السنوية — قادم هذا الأسبوع*'); su.forEach(p => L.push(`🚀 ${p.title} (${p.due || p.prep})`)) }
  return L.length > 1 ? L.join('\n') : null;
}

async function waPost(body) {
  const r = await fetch(`https://graph.facebook.com/v21.0/${process.env.WA_PHONE_ID}/messages`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + process.env.WA_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ messaging_product: 'whatsapp' }, body)),
  });
  if (!r.ok) throw new Error('WA HTTP ' + r.status + ' ' + (await r.text()).slice(0, 300));
}
function chunk(s, n) { const out = []; let cur = ''; for (const line of String(s).split('\n')) { if ((cur + '\n' + line).length > n && cur) { out.push(cur); cur = line } else cur = cur ? cur + '\n' + line : line } if (cur) out.push(cur); return out }

// يرجع true لو عدّل DB (عشان notify.js يحفظه)
async function sendWhatsApp(DB, texts, dry) {
  const to = String(process.env.WA_TO || '').split(',').map(s => s.replace(/\D/g, '')).filter(Boolean);
  texts = texts.filter(Boolean);
  if (!to.length || !texts.length || !process.env.WA_TOKEN) { console.log('whatsapp: skipped'); return false }
  DB.wa = DB.wa || {}; DB.wa.seen = DB.wa.seen || {}; DB.wa.pending = DB.wa.pending || {};
  let changed = false;
  for (const n of to) {
    const open = Date.now() - (DB.wa.seen[n] || 0) < WINDOW;
    if (dry) { console.log('[dry wa]', n, open ? 'direct' : 'pending', texts.length); continue }
    try {
      if (open) {
        for (const t of texts) for (const p of chunk(t, 3800)) await waPost({ to: n, type: 'text', text: { body: p } });
        console.log('wa direct', n);
      } else {
        DB.wa.pending[n] = texts; changed = true; // الملخص الجديد يحل محل القديم
        if (process.env.WA_TEMPLATE) {
          await waPost({ to: n, type: 'template', template: { name: process.env.WA_TEMPLATE, language: { code: process.env.WA_TEMPLATE_LANG || 'ar' } } });
          console.log('wa template', n);
        } else console.log('wa pending (يوصل أول ما يرسل رسالة)', n);
      }
    } catch (e) { console.error('wa error', n, e.message) }
  }
  return changed;
}

module.exports = { digestText, budgetText, weeklyText, sendWhatsApp };
