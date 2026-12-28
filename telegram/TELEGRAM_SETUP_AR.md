# إعداد تنبيهات Telegram (مرة واحدة)

1. في Telegram افتح @BotFather وأرسل /newbot وانسخ رمز البوت (لا ترسله لأحد).
2. افتح البوت الجديد واضغط Start.
3. افتح @userinfobot لمعرفة رقمك (CHAT_ID).
4. في Firebase Console ثم Authentication انسخ User UID لحساب المدير (OWNER_UID).
5. افتح script.google.com ثم مشروع جديد، والصق محتوى Code.gs.
6. من Project Settings ثم Script Properties أضف: BOT_TOKEN و CHAT_ID و OWNER_UID.
7. اختر Deploy ثم New deployment ثم Web app: التنفيذ باسمك، والوصول Anyone.
8. انسخ الرابط المنتهي بـ /exec وضعه في js/telegram.js داخل URL: "".
9. عند تحديث ملف `telegram/Code.gs` من GitHub، الصق النسخة الجديدة في مشروع Apps Script ثم افتح Deploy > Manage deployments > Edit، واختر New version ثم Deploy. استخدم تعديل النشر الحالي حتى يبقى رابط /exec نفسه.
10. انشر التطبيق، ثم اختبر إضافة منتج أو تعديل كميته أو تسجيل شراء/بيع من حساب المدير أو العامل. يجب أن يصل إشعار العملية، ويصل تنبيه المخزون عند انخفاض الكمية أو نفادها.

**مهم:** ملف Code.gs في GitHub لا يحدّث مشروع Apps Script المنشور تلقائياً. يجب تنفيذ خطوة النشر أعلاه بعد تحديثه. لا تضع BOT_TOKEN في GitHub أو داخل ملفات التطبيق.
