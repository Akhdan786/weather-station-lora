# Format data dari RX ke Supabase

RX mengirim data ke fungsi `ingest` di Supabase. Alamatnya memakai nama `clever-worker`.

| | |
|---|---|
| Alamat | `https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker` |
| Metode | `POST` |
| Header | `Content-Type: application/json` dan `x-device-token: <DEVICE_TOKEN>` |
| Isi | satu data, atau array berisi 1 sampai 50 data |
| Ukuran | maksimal 64 KB sekali kirim |
| Timeout di RX | 15 detik |

Token cukup disimpan di RX. Jangan ditulis di repo, website, atau Serial Monitor.

## Isi data

| Field | Tipe | Keterangan |
|---|---|---|
| `node_id` | string | Wajib. ID alat, 1 sampai 32 karakter `A-Z a-z 0-9 _ -`. Website menampilkan `TX01`. |
| `seq` | integer | Wajib. Nomor urut paket dari TX, 0 sampai 2147483647. Boleh mulai lagi dari 0 setelah TX restart. |
| `measured_at` | string | Wajib. Waktu ukur dari RTC di TX, contoh `2026-12-22T13:05:30+07:00`. |
| `temp_bme` | number/null | Suhu BMP280, °C |
| `hum_bme` | number/null | Kosongkan, karena BMP280 tidak mengukur kelembapan |
| `pressure_hpa` | number/null | Tekanan BMP280, hPa |
| `temp_dht` | number/null | Suhu DHT22, °C |
| `hum_dht` | number/null | Kelembapan DHT22, %RH |
| `lux` | number/null | Cahaya BH1750, lux |
| `dew_point` | number/null | Titik embun, °C, dihitung di TX dari DHT22 |
| `heat_index` | number/null | Heat index, °C, dihitung di TX dari DHT22 |
| `rain_rate_mmh` | number/null | Intensitas hujan, mm/jam |
| `rain_today_mm` | number/null | Hujan sejak jam 00.00, mm |
| `rssi` | number/null | RSSI yang diterima RX, dBm |
| `snr` | number/null | SNR yang diterima RX, dB |

Yang perlu diperhatikan:

- Kalau sensor gagal dibaca, kirim `null`. Jangan kirim 0, -999, atau NaN, karena 0 akan dianggap angka asli.
- Angka ditulis tanpa tanda kutip, jadi `28.4`, bukan `"28.4"`.
- Nilai yang tidak masuk akal, misalnya kelembapan 6553.5, disimpan sebagai `null`. Data lainnya tetap masuk.
- `measured_at` harus memakai zona waktu, `+07:00` atau `Z`.
- Data ditolak kalau tahunnya sebelum 2026. Biasanya itu berarti RTC belum diatur atau baterainya habis.
- Data juga ditolak kalau waktunya lebih dari 10 menit di depan jam server.
- Data dengan `node_id` dan `measured_at` yang sama hanya disimpan sekali, jadi RX aman mengirim ulang.
- Field lain diabaikan. `received_at` diisi oleh server.

## Contoh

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

Kalau mengirim beberapa data sekaligus, masukkan ke array. Di contoh ini DHT22 gagal dibaca pada data kedua:

```json
[
  { "node_id": "TX01", "seq": 1533, "measured_at": "2026-12-22T13:06:12+07:00", "temp_bme": 28.4, "pressure_hpa": 1008.6, "temp_dht": 28.8, "hum_dht": 75.4, "lux": 11980, "dew_point": 24.3, "heat_index": 32.9, "rain_rate_mmh": 0, "rain_today_mm": 3.2, "rssi": -93, "snr": 7.0 },
  { "node_id": "TX01", "seq": 1534, "measured_at": "2026-12-22T13:06:55+07:00", "temp_bme": 28.5, "pressure_hpa": 1008.5, "temp_dht": null, "hum_dht": null, "lux": 12102, "dew_point": null, "heat_index": null, "rain_rate_mmh": 0, "rain_today_mm": 3.2, "rssi": -91, "snr": 7.8 }
]
```

## Jawaban server

| Kode | Artinya | Yang dilakukan RX |
|---|---|---|
| 200 | Data sudah diproses: diterima, duplikat, atau ditolak | Lanjut ke data berikutnya, termasuk kalau datanya ditolak |
| 400 | JSON rusak atau array kosong | Jangan kirim ulang. Pindahkan ke file terpisah di SD card, lalu lanjut. |
| 401 | Token salah atau tidak ada | Jangan hapus data. Perbaiki token, lalu coba lagi tiap 5 menit. |
| 413 | Lebih dari 50 data atau lebih dari 64 KB | Pecah jadi beberapa kiriman |
| 5xx | Server atau database sedang bermasalah | Kirim ulang data yang sama, jedanya makin lama sampai 5 menit |
| Tidak ada jawaban | Belum tentu tersimpan | Kirim ulang data yang sama |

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

`index` adalah urutan data di array, mulai dari 0.

Contoh jawaban error:

```json
{ "error": "unauthorized", "message": "x-device-token salah atau tidak ada" }
{ "error": "invalid_json", "message": "Body bukan JSON yang valid" }
{ "error": "server_error", "message": "database tidak dapat dihubungi: ...", "retry": true }
```

## Urutan kerja RX

1. Simpan setiap paket LoRa yang benar ke SD card dulu, baru dikirim ke server.
2. Kalau jawabannya 200, tandai data itu selesai dan lanjut ke berikutnya.
3. Kalau jawabannya 5xx atau tidak ada jawaban, biarkan data di antrean dan kirim ulang setelah jeda.
4. Setelah Wi-Fi tersambung lagi, kirim semua data yang tertunda. Data yang sampai lebih dari 5 menit setelah diukur ditandai "data menyusul" di website.

## Catatan untuk TX

- Pakai library BMP280 seperti `Adafruit_BMP280`. Library BME280 tidak bisa membaca BMP280 karena ID chip-nya berbeda (0x58, sedangkan BME280 0x60).
- Di paket LoRa, nilai yang kosong ditulis `nan`. RX mengubahnya jadi `null`.
- `seq` naik 1 setiap kali TX mengirim, termasuk kalau paketnya tidak sampai ke RX. Dari situ website menghitung paket hilang, misalnya 5 lalu 8 berarti 2 paket hilang. Kalau `seq` turun atau sama, website menganggap TX restart.
- `rain_today_mm` kembali ke 0 pada jam 00.00. Selain itu nilainya harus naik terus, karena hujan per jam dihitung dari kenaikannya.
- Jam RTC diatur ke WIB dan `measured_at` diakhiri `+07:00`.

## Mencoba dengan curl

```bash
export DEVICE_TOKEN='token-anda'

curl -i -X POST 'https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker' \
  -H 'Content-Type: application/json' \
  -H "x-device-token: $DEVICE_TOKEN" \
  --data-binary '{"node_id":"TEST","seq":1,"measured_at":"2026-12-22T13:05:30+07:00","temp_bme":28.4,"pressure_hpa":1008.6,"rain_today_mm":0,"rssi":-92,"snr":7.5}'
```

Pakai `node_id` `TEST` supaya data percobaan tidak muncul di halaman utama. Skrip yang lebih lengkap ada di folder `scripts/`.
