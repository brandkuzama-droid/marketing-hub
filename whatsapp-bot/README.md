# بوت واتساب لمنصة التسويق

يربط المنصة برقم واتساب مخصص:
- **ترسل له رسالة** (مثل: "كرزة تصوير سفرة الفطور من ٧ لـ ١٠ ديسمبر" أو "خلصت تصوير السفرة")، فيضيف البند أو يغيّر حالته ويرد بتأكيد.
- **يرسل لك كل صباح** الملخص اليومي وتنبيه الميزانية، ويوم الأحد التقرير الأسبوعي.

## كيف يشتغل
| الجزء | المكان |
|---|---|
| استقبال الرسائل وفهمها (Claude) وتعديل البنود | `whatsapp-bot/worker.js` على Cloudflare Workers (مجاني) |
| الإشعارات الصباحية | `notify-wa.js` داخل GitHub Actions (نفس إيميل الصباح، الساعة 6) |
| البيانات | نفس JSONBin حق المنصة (`DB.wa` للحالة الداخلية للبوت) |

**قاعدة ميتا (نافذة 24 ساعة) — الوضع المجاني:** إذا كلّمت البوت خلال آخر 23 ساعة، يوصلك الملخص الصباحي كامل مباشرة. وإذا لا، ينحفظ الملخص، وأول ما ترسل للبوت أي رسالة (مثل "صباح الخير") يرسله لك. ما يحتاج طريقة دفع في ميتا.
(اختياري لاحقًا: لو أضفتوا طريقة دفع، اضبطوا `WA_TEMPLATE` = `marketing_digest` فيوصل تنبيه الصباح من نفسه.)

## خطوات الإعداد
1. **رقم جديد** ما عليه واتساب (لا تطبيق عادي ولا بزنس).
2. **Meta for Developers** ← أنشئ App من نوع Business تحت حساب البزنس الموثّق ← أضف منتج WhatsApp ← أضف الرقم وفعّله بالـ SMS ← انسخ **Phone number ID**.
3. **Business Settings ← System users** ← أنشئ مستخدم Admin ← أعطه الـ App وحساب واتساب ← Generate token بصلاحيات `whatsapp_business_messaging` و `whatsapp_business_management` (بدون انتهاء) ← هذا **WA_TOKEN**.
4. **App Settings ← Basic** ← انسخ **App Secret**.
5. (اختياري، يحتاج طريقة دفع) قالب `marketing_digest` في WhatsApp Manager، فئة Utility، لغة Arabic، وزر Quick reply: `اعرض الملخص`.
6. **مفتاح Claude API** من console.anthropic.com.
7. **Cloudflare** ← Workers ← Create ← الصق `worker.js` ← Deploy ← أضف الأسرار (Secrets):
   `WA_TOKEN`, `WA_PHONE_ID`, `WA_WABA_ID`, `WA_APP_SECRET`, `WA_VERIFY_TOKEN` (كلمة تختارها), `WA_ALLOWED` (رقمك بصيغة 9665XXXXXXXX)، `JSONBIN_KEY`, `ANTHROPIC_KEY`.
8. **Meta App ← WhatsApp ← Configuration ← Webhook**: الرابط = رابط الـ Worker، و Verify token = نفس `WA_VERIFY_TOKEN` ← Verify ← اشترك في حقل `messages`.
9. **GitHub ← Settings ← Secrets ← Actions**: أضف `WA_TOKEN`, `WA_PHONE_ID`, `WA_TO` (رقمك). (`WA_TEMPLATE` اختياري.)
10. افتح `<رابط الـ Worker>/setup?key=<WA_VERIFY_TOKEN>` مرة وحدة عشان يشترك التطبيق في حساب الواتساب.
11. جرّب: أرسل "وش عندي اليوم" للرقم.

## أمثلة رسائل
- `شاهان حملة جوجل ماب تبدأ الأحد وتخلص آخر الشهر`
- `لوزية بوست عرض الويكند الخميس`
- `بديت في تصوير سفرة الفطور` → جاري
- `خلصت بوست لوزية` → مكتمل
- `وش المتأخر؟` / `وش عندي هالأسبوع؟`

الحذف ما يصير من الواتساب، يكون من المنصة فقط.
