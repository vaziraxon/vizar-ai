# AI kalitlarini olish va Vercel'ga qo'yish

## 1. Anthropic (Claude) kaliti
1. [console.anthropic.com](https://console.anthropic.com) saytida ro'yxatdan o'ting yoki hisobingizga kiring.
2. **Settings → Billing** bo'limida kredit qo'shing. Sinov uchun $10–20 yetadi.
3. **Settings → API Keys → Create Key** ni bosing. Nomi: `vizarai-preview`. Kalit `sk-ant-…` bilan boshlanadi.
4. **Settings → Limits** bo'limida oylik xarajat chegarasini qo'ying, masalan $50. Bu ikkinchi himoya qatlami.

## 2. OpenAI kaliti
1. [platform.openai.com](https://platform.openai.com) saytiga kiring.
2. **Settings → Billing** bo'limida kredit qo'shing, masalan $20.
3. **API keys → Create new secret key** ni bosing. Nomi: `vizarai-preview`. Ruxsat turi: *All*. Kalit `sk-…` bilan boshlanadi.
4. **Settings → Limits** bo'limida *Monthly budget* qo'ying, masalan $50.

Kalitni hech kimga yubormang va chatga yozmang. U faqat Vercel'da saqlanadi.

## 3. Vercel'ga qo'yish (avval faqat Preview)
1. [vercel.com](https://vercel.com) → `vizarai` jamoasi → **vizar-ai-z2ez** → **Settings → Environment Variables**.
2. **Add New** tugmasini bosing:
   - Key: `ANTHROPIC_API_KEY`, Value: Anthropic kaliti, Environment: faqat **Preview**. Production'ni belgilamang.
   - Key: `OPENAI_API_KEY`, Value: OpenAI kaliti, Environment: faqat **Preview**.
3. **Save**.
4. **Deployments** bo'limida `feat/ai-beta-voice` branch'ining oxirgi deploy'ini oching → **⋯ → Redeploy**. Yangi kalitlar faqat qayta build qilingandan keyin ishlaydi.

## 4. Preview'da sozlash
1. Preview manzilida tizimga kiring (email va parol bilan; Google faqat asosiy domenda ishlaydi).
2. `/admin/ai` sahifasini oching:
   - **Oylik byudjet** va **Kunlik byudjet**ni qo'ying. Masalan, $250 umumiy byudjetdan oyiga $60 va kuniga $5.
   - **Qo'lda ruxsat** bo'limida o'zingizni qo'shing (masalan, 30 daqiqa ovoz), shunda obunasiz ham sinay olasiz.
3. **Suhbat mashqi** sahifasida ovozli suhbatni, **Kutubxona / AI yordamchi**da matnli savolni sinab ko'ring.
4. Xarajatlar `/admin/ai` sahifasida provayderlar bo'yicha ajratib ko'rsatiladi.

## 5. Production
Preview'dagi sinov o'tgandan keyin, sizning tasdig'ingiz bilan:
- kalitlarni **Production** muhitiga ham qo'shamiz;
- `supabase/ai_voice_cron.sql`'ni qo'llaymiz (har daqiqada ochiq qolgan sessiyalarni yopadi);
- PR'ni merge qilamiz.
