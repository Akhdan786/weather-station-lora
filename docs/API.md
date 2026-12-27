# Kontrak API ingest (untuk tim firmware RX)

Node RX (ESP32) mengirim data yang sudah tersimpan di SD card ke Edge Function Supabase `ingest`
(slug URL-nya `clever-worker`; gunakan URL di tabel di bawah, bukan `/functions/v1/ingest`).
Dokumen ini menjelaskan format permintaan, arti setiap jawaban, dan apa yang harus dilakukan RX.

## Ringkasan

| | |
|---|---|
| URL | `https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker` |
| Metode | `POST` |
| Header wajib | `Content-Type: application/json` dan `x-device-token: <DEVICE_TOKEN>` |
| Body | satu objek data, atau array berisi 1 sampai 50 objek data |
| Ukuran maksimal | 64 KB per request |
| Timeout yang disarankan di RX | 15 detik |

`DEVICE_TOKEN` diberikan oleh admin Supabase. Simpan token itu hanya di firmware atau di file konfigurasi
di SD card. Jangan menulisnya di repo, di web, atau di log serial. Tidak perlu header `Authorization`.

## Isi satu data

| Field | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `node_id` | string | ya | ID node TX, 1–32 karakter `A-Z a-z 0-9 _ -`. Dasbor menampilkan `TX01`. |
| `seq` | integer | ya | Nomor urut paket dari TX, naik 1 per paket yang dikirim TX (0 sampai 2147483647). Boleh kembali ke 0 setelah TX restart. |
| `measured_at` | string | ya | Waktu ukur dari RTC DS3231 di TX, **ISO 8601 dengan zona**, contoh `2026-12-22T13:05:30+07:00`. |
| `temp_bme` | number/null | tidak | Suhu **BMP280**, °C. Nama field-nya tetap `temp_bme`. |
| `hum_bme` | number/null | tidak | Kirim `null` atau hilangkan. BMP280 tidak mengukur kelembapan. |
| `pressure_hpa` | number/null | tidak | Tekanan BMP280, hPa |
| `temp_dht` | number/null | tidak | Suhu DHT22, °C |
| `hum_dht` | number/null | tidak | Kelembapan DHT22, %RH. Satu-satunya sumber kelembapan. |
| `lux` | number/null | tidak | Cahaya BH1750, lux |
| `dew_point` | number/null | tidak | Titik embun, °C (dihitung di TX dari DHT22) |
| `heat_index` | number/null | tidak | Heat index, °C (dihitung di TX dari DHT22) |
| `rain_rate_mmh` | number/null | tidak | Intensitas hujan, mm/jam |
| `rain_today_mm` | number/null | tidak | Akumulasi hujan sejak 00.00 waktu RTC, mm. Direset ke 0 pada 00.00. |
| `rssi` | number/null | tidak | RSSI paket LoRa yang diterima RX, dBm |
| `snr` | number/null | tidak | SNR paket LoRa yang diterima RX, dB |

Aturan:

- Jika sensor gagal terbaca, kirim `null` atau hilangkan field-nya. **Jangan kirim 0, -999, atau NaN.**
  Nilai 0 akan tampil sebagai angka sungguhan.
- Angka harus bertipe number JSON (`28.4`), bukan string (`"28.4"`).
- Nilai di luar rentang wajar (misalnya `hum_dht` 6553.5 dari DHT22 yang error) disimpan sebagai `null`.
  Data lainnya tetap masuk, dan jawaban server berisi `warnings`.
- Field lain yang tidak dikenal diabaikan. `received_at` diisi server.

Aturan `measured_at`:

- Wajib memakai zona: `+07:00` atau `Z`. `2026-12-22 13:05:30` (tanpa `T` dan tanpa zona) ditolak.
- Ditolak jika tahunnya sebelum 2026. Ini biasanya tanda RTC belum diatur atau baterai CR2032 habis.
- Ditolak jika lebih dari 10 menit di masa depan menurut jam server. Artinya RTC terlalu cepat.
- Pasangan (`node_id`, `measured_at`) unik. Mengirim data yang sama dua kali aman, karena kiriman kedua dihitung
  sebagai duplikat dan diabaikan. Karena itu RX boleh mengirim ulang tanpa khawatir data ganda.

## Contoh body

Satu data:

```json
{
  "node_id": "TX01",
  "seq": 1532,
  "measured_at": "2026-12-22T13:05:30+07:00",
  "temp_bme": 28.4,
  "hum_bme": null,
  "pressure_hpa": 1008.6,
  "temp_dht": 28.9,
  "hum_dht": 75.2,
  "lux": 12034,
  "dew_point": 24.3,
  "heat_index": 32.9,
  "rain_rate_mmh": 0,
  "rain_today_mm": 3.2,
  "rssi": -92,
  "snr": 7.5
}
```

Kiriman susulan (array, maksimal 50), dengan DHT22 gagal terbaca pada data kedua:

```json
[
  { "node_id": "TX01", "seq": 1533, "measured_at": "2026-12-22T13:06:12+07:00", "temp_bme": 28.4, "hum_bme": null, "pressure_hpa": 1008.6, "temp_dht": 28.8, "hum_dht": 75.4, "lux": 11980, "dew_point": 24.3, "heat_index": 32.9, "rain_rate_mmh": 0, "rain_today_mm": 3.2, "rssi": -93, "snr": 7.0 },
  { "node_id": "TX01", "seq": 1534, "measured_at": "2026-12-22T13:06:55+07:00", "temp_bme": 28.5, "hum_bme": null, "pressure_hpa": 1008.5, "temp_dht": null, "hum_dht": null, "lux": 12102, "dew_point": null, "heat_index": null, "rain_rate_mmh": 0, "rain_today_mm": 3.2, "rssi": -91, "snr": 7.8 }
]
```

## Jawaban server dan tindakan RX

| Kode | Arti | Tindakan RX |
|---|---|---|
| **200** | Kiriman sudah diproses. Setiap data **diterima**, **duplikat**, atau **ditolak**. | **Maju ke data berikutnya**, termasuk untuk data yang ditolak. Data yang ditolak tidak akan berubah hasilnya jika dikirim ulang. Catat alasannya ke log SD bila perlu. |
| **400** | Body bukan JSON yang valid, atau array kosong. | Jangan kirim ulang byte yang sama. Pindahkan kiriman itu ke file "rusak" di SD, lalu lanjutkan. |
| **401** | `x-device-token` salah atau tidak ada. | Jangan maju dan jangan hapus data. Ini masalah konfigurasi. Coba lagi tiap 5 menit, dan nyalakan LED/log error. |
| **413** | Lebih dari 50 data, atau body lebih dari 64 KB. | Pecah menjadi kiriman yang lebih kecil, lalu kirim ulang. |
| **5xx** | Gangguan server: database tidak terjangkau, secret belum diatur, atau Supabase bermasalah. | **Kirim ulang data yang sama** nanti, dengan jeda yang makin panjang (misalnya 10 s, 30 s, 60 s, lalu maksimal 5 menit). |
| **timeout / tidak ada jawaban** | Tidak diketahui apakah data tersimpan. | **Kirim ulang data yang sama.** Aman, karena data yang sudah tersimpan akan dihitung sebagai duplikat. |

Contoh jawaban 200:

```json
{
  "ok": true,
  "received": 3,
  "accepted": 2,
  "duplicates": 0,
  "rejected": 1,
  "rejected_items": [
    {
      "index": 1,
      "reason": "measured_at sebelum tahun 2026: RTC salah atau baterai RTC habis",
      "node_id": "TX01",
      "measured_at": "2000-01-01T00:00:12+07:00"
    }
  ],
  "warnings": [
    { "index": 2, "field": "hum_dht", "reason": "hum_dht = 6553.5 di luar rentang 0..100, disimpan sebagai null" }
  ]
}
```

`index` menunjuk posisi data di array yang dikirim, dimulai dari 0. Untuk kiriman satu objek, index-nya 0.

Contoh jawaban error:

```json
{ "error": "unauthorized", "message": "x-device-token salah atau tidak ada" }
{ "error": "invalid_json", "message": "Body bukan JSON yang valid" }
{ "error": "server_error", "message": "database tidak dapat dihubungi: ...", "retry": true }
```

## Alur yang disarankan di RX

1. Setiap paket LoRa yang valid ditulis ke SD card (antrean) **sebelum** dikirim ke server.
2. Saat Wi-Fi tersambung, ambil hingga 50 data terlama dari antrean, lalu kirim sebagai array.
3. Jika jawabannya 200, tandai semua data dalam kiriman itu sebagai selesai, lalu lanjutkan ke data berikutnya.
4. Jika jawabannya 5xx atau timeout, simpan antrean apa adanya dan kirim ulang data yang sama setelah jeda.
5. Setelah Wi-Fi putus lalu tersambung lagi, habiskan antrean dengan batch 50. Dasbor menandai data yang
   `received_at`-nya lebih dari 5 menit setelah `measured_at` sebagai "data menyusul".

## Catatan untuk firmware TX

- Sensor suhu dan tekanan adalah **BMP280**, bukan BME280. Pakai library BMP280 (misalnya `Adafruit_BMP280`).
  Library BME280 menolak BMP280 karena ID chip-nya berbeda (0x58, sedangkan BME280 0x60).
- Kolom kelembapan BMP280 di paket LoRa diisi `nan`. RX mengubahnya menjadi `null`.
- Titik embun dan heat index dihitung dari suhu dan kelembapan DHT22. Jika DHT22 gagal, isi keduanya `nan`.
- `seq` naik 1 untuk **setiap paket yang dikirim**, termasuk paket yang tidak sampai ke RX. Dasbor menghitung
  paket hilang dari lompatan `seq` (5 lalu 8 berarti 2 paket hilang). Jika `seq` turun atau sama dengan sebelumnya
  (misalnya kembali ke 0), dasbor mencatatnya sebagai TX restart dan tidak menghitungnya sebagai paket hilang.
- `rain_today_mm` direset pada 00.00 waktu RTC. Dasbor menghitung hujan per jam dari kenaikan nilai ini,
  jadi nilai harus naik terus sepanjang hari.
- Atur RTC DS3231 ke WIB (UTC+7) dan kirim `measured_at` dengan akhiran `+07:00`.

## Contoh curl

```bash
export DEVICE_TOKEN='isi-token-anda'   # jangan tulis token di file

curl -i -X POST 'https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker' \
  -H 'Content-Type: application/json' \
  -H "x-device-token: $DEVICE_TOKEN" \
  --data-binary '{"node_id":"TEST","seq":1,"measured_at":"2026-12-22T13:05:30+07:00","temp_bme":28.4,"pressure_hpa":1008.6,"rain_today_mm":0,"rssi":-92,"snr":7.5}'
```

Kiriman array:

```bash
curl -i -X POST 'https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker' \
  -H 'Content-Type: application/json' \
  -H "x-device-token: $DEVICE_TOKEN" \
  --data-binary '[{"node_id":"TEST","seq":2,"measured_at":"2026-12-22T13:06:12+07:00","temp_bme":28.4},{"node_id":"TEST","seq":3,"measured_at":"2026-12-22T13:06:55+07:00","temp_bme":null}]'
```

Gunakan `node_id` `TEST` untuk percobaan agar data tidak tampil di dasbor `TX01`. Skrip uji lengkap ada di
`scripts/test-ingest.ps1` (PowerShell) dan `scripts/test-ingest.sh` (bash).
