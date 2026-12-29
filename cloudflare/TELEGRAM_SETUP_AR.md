# Stock Pro Telegram Worker — المرحلة الثانية

هذا Worker مستقل عن Cloudflare Pages. أصبحت المرحلة الثانية تدعم ربط حساب المدير أو العامل بحساب Telegram باستخدام رمز قصير الصلاحية ولمرة واحدة. أوامر قراءة المنتجات والمبيعات والتقارير لم تُفعّل بعد.

## الملفات
- `worker.js`: webhook Telegram وواجهات ربط الحساب والتحقق من Firebase.
- `wrangler.toml`: إعداد Worker المستقل.
- `../js/telegram-link.js`: واجهة الربط داخل التطبيق.

## أسرار Cloudflare المطلوبة
من Workers & Pages → stock-pro-telegram → Settings → Variables and Secrets تأكد من وجود القيم التالية كـ **Secrets**:

- `BOT_TOKEN`: رمز البوت من BotFather.
- `TELEGRAM_WEBHOOK_SECRET`: نفس السر الذي استُخدم عند تسجيل Telegram webhook.
- `FIREBASE_SERVICE_ACCOUNT`: محتوى JSON لحساب خدمة Firebase الخاص بالمشروع `smart-shop-manager-91f19`.

لا تضع أيّاً من هذه القيم في GitHub أو داخل ملفات الواجهة. مفتاح Firebase Web API الموجود في Worker هو مفتاح عمومي خاص بتطبيق Firebase، وليس مفتاح حساب الخدمة.

## نشر النسخة الجديدة
1. افتح Cloudflare → Workers & Pages → `stock-pro-telegram`.
2. افتح Edit Code.
3. استبدل محتوى Worker كاملاً بمحتوى هذا الملف `cloudflare/worker.js` من فرع `main`.
4. احفظ ثم اضغط Deploy.
5. لا تغيّر اسم Worker أو مسار webhook أو قيمة `TELEGRAM_WEBHOOK_SECRET`.
6. انتظر نشر Cloudflare Pages للموقع بعد تحديث ملفات GitHub، إذا كان النشر التلقائي مفعّلاً.

## اختبار التشغيل
افتح:
`https://stock-pro-telegram.abdotlt33.workers.dev/health`

النسخة الجديدة يجب أن تعيد JSON يتضمن:
`{"ok":true,"service":"stock-pro-telegram","phase":2}`

## طريقة ربط الحساب
1. افتح Stock Pro وسجّل الدخول كمدير أو عامل.
2. افتح الإعدادات ثم بطاقة ربط Telegram.
3. اضغط «إنشاء رمز ربط».
4. افتح المحادثة الخاصة مع `@StockProDZ_Bot` وأرسل الأمر المعروض كما هو، بصيغة `/link CODE`.
5. الرمز صالح لمدة خمس دقائق ويُستهلك مرة واحدة.
6. أرسل `/account` للتأكد من حالة الربط.
7. لإلغاء الربط أرسل `/unlink` من المحادثة الخاصة.

## الضوابط الحالية
- يتحقق Worker من Firebase ID token قبل إنشاء رمز.
- يستخرج Worker UID من Firebase ولا يثق بهوية يرسلها المتصفح.
- يتحقق من سجل عضوية العامل النشط أو وجود حساب المدير.
- يخزن بصمة SHA-256 للرمز بدلاً من تخزين الرمز الخام.
- يستهلك الرمز وينشئ سجلي الربط في عملية Firestore ذرية مع شروط منع الكتابة فوق ربط موجود.
- يُراجع دور العامل والفرع عند استهلاك الرمز، ولا يقبل أوامر الربط من مجموعات Telegram.
- لا يقرأ البوت حتى الآن بيانات المبيعات أو الأرباح أو أسعار الشراء. هذه الأوامر تبقى غير مفعّلة حتى تُنفّذ اختبارات صلاحيات مستقلة.

## ملاحظات
- يبقى تكامل Google Apps Script القديم في التطبيق دون تغيير.
- إذا ظهر خطأ في الربط، راجع Cloudflare Worker Logs دون مشاركة أسرار أو رموز.
- لا تشارك رمز الربط مع أي شخص؛ من يحصل عليه خلال مدة صلاحيته قد يربط حساب Telegram الخاص به بحساب Stock Pro.
