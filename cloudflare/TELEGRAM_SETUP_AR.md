# Stock Pro Telegram Worker — المرحلة الأولى

هذا Worker مستقل عن Cloudflare Pages، ولا يستبدل تكامل Google Apps Script القديم الموجود في التطبيق. المرحلة الأولى تستقبل أوامر Telegram وترد برسائل تعريفية فقط. **قراءة Firebase وربط الحسابات لم تُفعّل في هذه المرحلة.**

## الملفات
- `worker.js`: webhook آمن يتحقق من Telegram webhook secret.
- `wrangler.toml`: إعداد نشر Worker منفصل باسم `stock-pro-telegram`.

## إنشاء Worker من لوحة Cloudflare (الهاتف)
1. افتح Workers & Pages ثم Create → Worker.
2. الاسم: `stock-pro-telegram`.
3. أنشئ Worker والصق محتوى `worker.js` ثم Deploy.
4. من Settings → Variables and Secrets أضف كـ **Secrets**:
   - `BOT_TOKEN`: رمز البوت الجديد الذي تنشئه/تجدده عبر BotFather.
   - `TELEGRAM_WEBHOOK_SECRET`: قيمة عشوائية طويلة من أحرف إنجليزية وأرقام وشرطة سفلية أو شرطة.
5. لا تضع أي قيمة سرية في GitHub أو في محادثة.

## تعيين webhook
بعد النشر خذ عنوان Worker، ثم افتح الرابط التالي بعد استبدال القيم محلياً في المتصفح (لا ترسل عنوان الطلب بعد وضع BOT_TOKEN لأي شخص):
`https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=<WORKER_URL>/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>`

الأفضل تنفيذ طلب POST إلى Telegram Bot API من أداة موثوقة بدلاً من حفظ الرابط الحساس في سجل المتصفح. لا تضع BOT_TOKEN في ملفات المشروع.

## الاختبار
- افتح `https://<WORKER_SUBDOMAIN>.workers.dev/health` ويجب أن يعيد JSON فيه `ok: true`.
- أرسل `/start` إلى @StockProDZ_Bot.
- جرّب `/help`.
- بقية الأوامر تُظهر حالياً أن الربط لم يُفعّل بعد، وهذا مقصود حتى لا توحي للمستخدم بأنها تقرأ بيانات حقيقية.

## ما بعد المرحلة الأولى
المرحلة التالية تنشئ ربطاً برمز لمرة واحدة من داخل Stock Pro، مع صلاحية قصيرة وتخزين آمن، وربط Telegram ID بهوية Firebase UID ودور المستخدم وownerUid وbranchId. يجب أن تتم كل قراءة من جهة الخادم مع تحقق صريح من صلاحيات المدير/العامل. لا تستخدم مدخلات Telegram لتحديد ownerUid أو role أو branchId دون مطابقة سجل الربط الموثوق.
