# Weather Station LoRa

Proyek PBL Kelompok B. Alat ini membaca suhu, kelembapan, tekanan udara, cahaya, dan curah hujan, lalu mengirim datanya lewat LoRa tiap 10 detik. Hasilnya bisa dilihat di website.

Website: https://akhdan786.github.io/weather-station-lora/

Kalau alatnya sedang mati, website tetap bisa dicoba pakai [data simulasi](https://akhdan786.github.io/weather-station-lora/?demo=1).

## Cara kerja

```
sensor -> TX (ESP32-S3) -> LoRa 433 MHz -> RX (ESP32) -> Wi-Fi -> Supabase -> website
```

TX membaca sensor dan mengirim datanya lewat LoRa. RX menerima data itu, menyimpannya ke SD card, lalu mengirimnya ke database Supabase. Website mengambil data dari database dan ikut berubah setiap ada data baru.

## Komponen

- TX: ESP32-S3, LoRa 433 MHz, DHT22, BMP280, BH1750, RTC DS3231, dan rain gauge
- RX: ESP32 DevKit V1, LoRa 433 MHz, dan modul SD card

## Isi repo

- `firmware/` program Arduino untuk TX dan RX
- `index.html`, `config.js`, `css/`, `js/` website
- `supabase/` tabel database dan fungsi yang menerima data dari RX
- `docs/` [panduan](docs/PANDUAN.md) dan [format data dari RX ke Supabase](docs/API.md)
- `scripts/`, `tests/` untuk pengujian

## Upload program ke alat

1. Buka folder TX atau RX di `firmware/`.
2. Copy `Private.example.h` jadi `Private.h`, lalu isi. TX hanya perlu password hotspot. RX perlu password hotspot, Wi-Fi, dan token.
3. Buka file `.ino` di Arduino IDE, pilih board, lalu upload. Board untuk TX adalah ESP32S3 Dev Module, untuk RX ESP32 Dev Module.

`Private.h` jangan di-upload ke GitHub, karena isinya password dan repo ini publik.

Setelah menyala, alat bisa diatur dari HP. Sambungkan HP ke hotspot `Weather-B-TX` atau `Weather-B-RX`, lalu buka `http://192.168.4.1`. Di TX ada pengaturan jam, interval kirim, dan kalibrasi hujan. Di RX ada pengaturan Wi-Fi dan token.

Versi yang kami pakai:

- Board ESP32 2.0.17
- LoRa 0.8.0 (Sandeep Mistry)
- Khusus TX: DHT sensor library 1.4.6, Adafruit BMP280 2.6.8, Adafruit Unified Sensor 1.1.15, Adafruit BusIO 1.17.0, BH1750 1.3.0, RTClib 2.1.4

## Menjalankan website di laptop

Website ini hanya HTML, CSS, dan JavaScript, jadi tidak perlu di-build. Laptop tetap harus tersambung internet, karena grafik (ECharts) dan data dimuat dari internet.

```bash
npx serve .
```

Lalu buka `http://localhost:3000`. Kalau mau pakai database sendiri, langkahnya ada di [panduan](docs/PANDUAN.md).

## Catatan

- Kelembapan hanya dari DHT22, karena BMP280 tidak bisa mengukur kelembapan.
- Tulisan cerah, mendung, atau hujan di website adalah perkiraan dari sensor cahaya dan hujan, bukan ramalan cuaca.
- Tombol Reset di website hanya mengosongkan tampilan di browser yang dipakai. Data di database tidak terhapus.
- Semua jam memakai WIB.
