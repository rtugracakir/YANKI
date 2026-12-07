# Yankı — Başvuru rehberi (Türkçe)

Bu klasörde proje kodu ve başvuru için gereken her şey hazır. Aşağıdaki adımları sırayla izleyin. Toplam süre 2–3 saat, bunun çoğunu video çekimi alıyor.

## 1. GitHub'a yükleyin (15 dk)
1. github.com'da **yanki** adında **public** bir repo açın.
2. Bu zip'teki her şeyi (klasör yapısını bozmadan) repoya yükleyin. Sitede "Add file → Upload files" ile sürükleyip bırakmanız yeterli.
3. **Settings → Pages → Source: Deploy from a branch → main / (root) → Save**.
4. 1–2 dakika sonra uygulamanız `https://KULLANICI-ADINIZ.github.io/yanki/` adresinde yayında olur.
5. `README.md` ve `submission/DEVPOST.md` içindeki `<your-github-username>`, `<YouTube link>` ve `<your name / team>` yerlerini doldurun.

## 2. Gerçek telefonlarda test edin (20 dk) — mutlaka yapın
- İki telefonda da linki açın. Mikrofon izni sorulduğunda **İzin ver** deyin.
- Telefon A'da **Kurtarıcı → Dinlemeyi başlat**, telefon B'de **SOS → SOS başlat**.
- 10–20 saniye içinde A'da kişi kartı görünmeli. Ardından A'dan **Cevap gönder**'e basın, B'de yeşil "Kurtarıcılar sizi duydu" kutusu çıkmalı.
- Telefonların medya sesi sonuna kadar açık olsun. iPhone'da sessiz mod kapalı olmalı.
- Kart görünmezse: telefonları biraz yaklaştırın, ortamı sessizleştirin ve **Laboratuvar → Sinyali hoparlörden çal** ile deneyin.
- Sonuçları not edin: "3 metreden, kapı kapalıyken çalıştı" gibi bir gerçek deneme sonucu, Devpost'ta **çok güçlü** bir kanıt olur. Bunu "Accomplishments" bölümüne ekleyin.

## 3. Videoyu çekin (60–90 dk)
`DEMO_VIDEO_SCRIPT.md` dosyasındaki senaryoyu izleyin. En etkileyici an, minderlerin altındaki telefonun sinyalinin diğer telefonda karta dönüşmesi ve ardından gelen "Sizi duyuyoruz" mesajı. Videoyu YouTube'a **Liste dışı** ya da **Herkese açık** olarak yükleyin.

## 4. Devpost'u doldurun (30 dk)
`DEVPOST.md` dosyasındaki bölümleri ilgili alanlara kopyalayın. Kapak görseli için uygulamanın ekran görüntülerini kullanın: kurtarıcı ekranı, SOS ekranı ve laboratuvar. Ekip üyelerini doğru girin.

## 5. Dürüstlük — bu önemli
Kurallar şunu söylüyor: *"Participants must acknowledge substantial external resources and clearly distinguish their own contributions."* Bu projenin kodunu bir yapay zekâ asistanı (Claude) yazdı. Bunu DEVPOST.md'deki "Originality & ownership statement" bölümünde açıkça belirtin ve **sizin** yaptıklarınızı yazın: gerçek telefon testleri, video, sunum ve varsa yaptığınız değişiklikler. Bunu gizlemek, ortaya çıkarsa diskalifiye sebebi olabilir. Açıkça belirtmek ise genelde sorun olmaz, çünkü yapay zekâ araçları artık yaygın olarak kabul ediliyor. Hackathon'un ayrıca bir yapay zekâ kuralı varsa onu da kontrol edin.

Jüri soru sorarsa cevap verebilmeniz için şu üç şeyi mutlaka anlayın:
- **Neden ses?** Enkaz altında telefonda hoparlör ve mikrofon hâlâ çalışır, şebeke ise çoğu zaman çöker. Kurtarıcılar zaten sesle arama yapıyor.
- **Nasıl çalışıyor?** Her ton 4 bit taşır, 16 farklı frekans kullanılır. Başta iki senkron tonu vardır. CRC hatalı mesajları eler. Zayıf sinyalde tekrarlar birleştirilir. Yankıya karşı ardışık tonlar iki ayrı frekans setinden seçilir.
- **Sınırları neler?** Prototip aşamasında, gerçek enkaz altında test edilmedi. Beton kalınlığına göre menzil değişir. Kurtarma köpeklerinin ve dinleme cihazlarının yerini almaz, onları tamamlar.

## 6. Göndermeden önce kontrol listesi
- [ ] Proje adı: **Yankı — Offline SOS over Sound**
- [ ] Açıklama: problem, çözüm, özellikler, teknolojiler (DEVPOST.md)
- [ ] Canlı link çalışıyor (telefondan da deneyin)
- [ ] GitHub reposu public, README görünüyor
- [ ] Demo videosu linki eklendi ve gerçek ürünü gösteriyor
- [ ] Ekip bilgileri doğru
- [ ] Yapay zekâ kullanımı ve sizin katkılarınız yazıldı
- [ ] Repoda şifre, API anahtarı ya da kişisel bilgi yok (zaten yok)

## Yerelde çalıştırma (isteğe bağlı)
```bash
python3 -m http.server 8000     # http://localhost:8000
npm test                        # modem testleri (Node 18+)
```
