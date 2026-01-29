# Binance Bot - Logo Kurulumu

## Adım 1: Binance Logosunu İndir

Aşağıdaki yollardan birini kullan:

### Seçenek A: Binance Resmi Logosu (Önerilen)
1. https://www.binance.com/resources/marketing/brand-kit adresine git
2. PNG formatında Binance logosu indir (sarı-mavi renk)
3. İndirilen dosyayı **`icon.png`** olarak adlandır
4. Dosyayı `C:\Users\Besa\Desktop\binancebotapp\` klasörüne koy

### Seçenek B: GitHub'dan İndir
1. Şu URL'den Binance logosunu indir:
   https://raw.githubusercontent.com/binance-chain/binance-logo/master/binance-circle-50.png

2. Dosyayı **`icon.png`** olarak adlandır
3. `C:\Users\Besa\Desktop\binancebotapp\` klasörüne koy

### Seçenek C: Başka Kaynaklar
- https://www.binancelogo.net/
- Binance resmî sosyal medya kanalları

## Adım 2: Dosya Kontrol

Logo dosyasının şurada olması gerekir:
```
C:\Users\Besa\Desktop\binancebotapp\
├── main.js
├── package.json
├── icon.png  ← BURAYA KOY
└── ...
```

## Adım 3: Uygulamayı Yeniden Başlat

1. Bot çalışıyorsa durdur
2. Terminal'de çalıştır: `npm start`
3. Pencere simgesi Binance logosu olacak
4. Masaüstü kısayolu da güncellenecek

## Tip: Logo Formatı

- **Boyut**: Minimum 256x256 pixel
- **Format**: PNG (saydam arka plan ideal)
- **Dosya Adı**: `icon.png` (zorunlu)

## Sorun Giderilmesi

Eğer logo görünmüyorsa:
1. Dosya adının `icon.png` olup olmadığını kontrol et
2. PNG dosyasının geçerli olup olmadığını kontrol et
3. Uygulamayı tamamen kapat ve yeniden başlat
4. Terminal'de hata var mı diye bak

---
Logo kurulduktan sonra Binance Bot tamamen markalı göründecek! 🟡🔵
