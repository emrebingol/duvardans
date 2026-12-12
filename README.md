# DuvarDans

Telefon kamerasıyla hareket takibi yapan poz-duvar oyunu. Dans modu ve dambıllı Güç modu.

Oyna: https://emrebingol.github.io/duvardans/

## TempoKoç — sesli kişisel antrenman koçu

Eller serbest, Türkçe konuşan antrenman koçu: tempo notlarına uyan tekrar sayacı, set/dinlenme takibi,
"dur / devam / atla / 30 saniye daha / 12 oldu" gibi sesli komutlar ve antrenman kartı.

Aç: https://emrebingol.github.io/duvardans/koc/

- **Koçla Planla:** koç süreni, yerini ve ekipmanını sorar; ısınma, ana bölüm ve soğumayı kurup başlatır.
- **Programımı Uygula:** programını yapıştır (`4 × 12-15 · 3-4 sn iniş` gibi); tarayıcında saklanır, birden çok gün varsa hangisini yapacağını sorar.
- Zamanlama, sayım ve temel komutlar cihazda, internet ve yapay zekâ olmadan çalışır. Ayarlar'dan kendi Anthropic API anahtarını eklersen
  koç doğal sohbet eder, programı kendisi kurar ve antrenman sırasında değiştirebilir (anahtar yalnızca tarayıcında saklanır).
- Sesli komut için Chrome, Edge ya da Safari gerekir; diğer tarayıcılarda dokunarak ve yazarak kullanılır.
- **Doğal ses (ücretsiz):** Ayarlar → Ses'ten açık kaynak [Piper](https://github.com/rhasspy/piper) Türkçe seslerinden biri
  (Fahrettin, Fettah, Dfki) bir kez indirilir (~93 MB) ve telefonda/tarayıcıda, internetsiz çalışır. Model dosyaları
  Hugging Face'ten, çalışma zamanı (onnxruntime-web, piper-phonemize/espeak-ng) jsDelivr'den gelir; depoda tutulmaz.
  Veri seti lisansları: Fahrettin ve Fettah CC0, Dfki CC BY-NC-SA 4.0 (ticari olmayan kullanım).

Testler: `node --test koc/tests/*.test.mjs`
