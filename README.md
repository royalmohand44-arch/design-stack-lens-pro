# Design & Stack Lens Pro

إضافة Chrome مستقلة لتحليل الهوية البصرية والحزمة التقنية للمواقع، مع صفحة معاينة تفاعلية منشورة كملفات ثابتة على Vercel.

## محتويات المشروع

```text
.
├── index.html                  # صفحة معاينة الواجهة ببيانات تجريبية
├── vercel.json                 # إعدادات استضافة Vercel والـ security headers
├── README.md                   # هذا الدليل
└── design-stack-lens-pro/      # إضافة المتصفح الفعلية (Manifest V3)
    ├── manifest.json
    ├── popup.html
    ├── popup.css
    ├── popup.js
    ├── content.js
    ├── detector.js
    ├── inspector.css
    ├── README.md
    └── icons/
```

## المعاينة على الويب

الصفحة الرئيسية `index.html` تعرض لوحة تحكم تفاعلية ببيانات توضيحية ثابتة. هي معاينة لواجهة الإضافة وليست فاحصاً حياً للمواقع؛ الوصول إلى التبويب النشط وواجهات `chrome.*` متاحان عند تثبيت الإضافة في متصفح متوافق فقط.

## تثبيت إضافة Chrome / Edge / Brave

1. نزّل المستودع وفك ضغطه.
2. افتح `chrome://extensions` أو `edge://extensions` أو صفحة الإضافات في Brave.
3. فعّل **Developer mode**.
4. اختر **Load unpacked**.
5. حدّد مجلد `design-stack-lens-pro/` نفسه، أي المجلد الذي يحتوي مباشرة على `manifest.json`.
6. ثبّت الإضافة في شريط الأدوات وابدأ استخدامها من أي صفحة `http` أو `https`.

## الوظائف

- كشف بصمات التقنيات وأطر العمل مع مستوى الثقة والإصدارات عند توفرها.
- تحليل الألوان والخطوط والتخطيط.
- فحص تفاعلي لعناصر الصفحة ونسخ CSS.
- فحص تباين الألوان وفق WCAG.
- تصدير CSS Variables وإعدادات Tailwind.
- لا يحتاج إلى Backend أو API key.

## النشر على Vercel

المشروع موقع ثابت؛ لا يحتاج إلى `npm install` أو أمر Build.

- **Framework Preset:** Other
- **Root Directory:** `./`
- **Build Command:** اتركه فارغاً
- **Output Directory:** اتركه فارغاً / جذر المشروع
- **Install Command:** اتركه فارغاً

يعتمد النشر على `index.html` في جذر المستودع، مع الاحتفاظ بمجلد الإضافة كاملاً كما هو.

## ملاحظات تقنية وأمنية

- لا ترفع ملفات `.env` أو مفاتيح خاصة أو ملفات توقيع الإضافة.
- مجلد `.vercel/` وملفات البناء المحلية مستثناة بواسطة `.gitignore`.
- صفحة المعاينة تستخدم بيانات تجريبية، ولا ينبغي اعتبار نتائجها تقريراً حقيقياً عن موقع خارجي.
- أذونات الإضافة مقتصرة على `activeTab` و`scripting` و`storage` كما هو موضح في `design-stack-lens-pro/manifest.json`.
