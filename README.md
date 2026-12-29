# Weather Station LoRa – Dasbor

Dasbor web untuk Weather Station Kelompok B. Node TX (ESP32-S3) mengirim data sensor lewat LoRa 433 MHz ke
node RX. RX menyimpan data ke SD card lalu mengirimnya ke Supabase melalui Edge Function `ingest`.
Halaman ini memuat data 24 jam dari Supabase sekali, lalu menambahkan setiap data baru dari pesan Realtime tanpa
mengambil ulang. Jika Realtime putus, baris baru diambil tiap 30 detik. Tab yang tidak dilihat lebih dari 1 menit
berhenti memakai kuota, lalu menyusul saat dibuka lagi.

Tombol **Reset** di bagian Riwayat memulai tampilan dari nol di browser yang menekannya. Data di Supabase tidak dihapus, dan
**Tampilkan semua** mengembalikannya.

Halaman ini memakai HTML, CSS, dan JavaScript biasa, tanpa build step. ECharts 5.6.0 dan
supabase-js 2.121.0 dimuat dari CDN jsDelivr dengan versi terkunci dan SRI.

```
index.html, config.js        halaman dan konfigurasi (path relatif, siap GitHub Pages)
css/style.css                gaya: warna tiap kondisi cuaca, panel kaca, dan semua gerakan
js/calc.js                   perhitungan: kondisi cuaca, status cahaya, paket hilang, hujan per jam, status TX/RX, peringatan, CSV
js/sky.js                    ikon kondisi cuaca dan efek latar: awan, bintang, hujan
js/sim.js                    generator data simulasi
js/source.js                 sumber data Supabase dan simulasi
js/app.js                    tampilan
supabase/schema.sql          tabel, izin, RLS, fungsi ringkasan, Realtime
supabase/functions/ingest/   Edge Function (satu file)
firmware/                    program Arduino untuk TX dan RX
docs/API.md                  kontrak API untuk tim firmware
scripts/test-ingest.*        uji ingest dari PowerShell dan bash
tests/                       tes otomatis (Node)
```

## 1. Setup Supabase (lewat Dashboard)

1. **Database.** Buka SQL Editor, tempel seluruh isi `supabase/schema.sql`, lalu klik Run. File ini aman
   dijalankan ulang. Hasilnya:
   - Tabel `readings` dengan kunci unik (`node_id`, `measured_at`).
   - RLS aktif. `anon` hanya boleh SELECT; `service_role` boleh SELECT dan INSERT.
   - Fungsi `readings_summary` untuk grafik, dengan EXECUTE untuk `anon`.
   - Tabel masuk ke publikasi `supabase_realtime`. Periksa di Database → Publications bahwa `readings` tercentang.
2. **Token perangkat.** Buat token acak:
   - PowerShell: `$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | % { $_.ToString('x2') })`
   - bash: `openssl rand -hex 32`

   Simpan token itu di Edge Functions → Secrets dengan nama `DEVICE_TOKEN`. Jangan taruh di repo atau di web.
3. **Edge Function.** Buka Edge Functions → Deploy a new function → Via Editor. Beri nama `ingest`, tempel isi
   `supabase/functions/ingest/index.ts`, lalu Deploy. Setelah itu, di Details, **matikan "Enforce JWT
   verification"** (sama dengan `verify_jwt = false`). Perangkat diautentikasi lewat header `x-device-token`.

   URL fungsi mengikuti *slug* yang dibuat saat fungsi pertama kali dibuat, bukan nama tampilannya. Di proyek ini
   slug-nya `clever-worker`, jadi URL-nya `https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker`.
   URL itu dipakai di `docs/API.md` dan sebagai bawaan skrip uji. Jika fungsi dibuat ulang dengan slug lain,
   ganti URL di ketiga tempat tersebut.
4. **Secret key.** Fungsi membaca kunci dari `SUPABASE_SECRET_KEYS` (entri `default`), yang disediakan Supabase
   untuk Edge Function. Pastikan proyek sudah punya secret key di Settings → API Keys. Jika kunci tidak
   tersedia, fungsi menjawab `500 server_misconfigured`.
5. **Web.** `config.js` sudah berisi URL proyek dan publishable key. Keduanya aman untuk publik karena
   publishable key hanya bisa membaca. `STATION_LOCATION` boleh diisi, misalnya `Gedung C, Lantai 3`.

## 2. Deploy ke GitHub Pages

1. Push isi folder ini ke repositori GitHub. `index.html` harus berada di root.
2. Buka Settings → Pages → Build and deployment. Pilih Source "Deploy from a branch", branch `main`,
   folder `/ (root)`, lalu Save.
3. Tunggu sekitar 1 menit. Dasbor akan tersedia di `https://<user>.github.io/<repo>/`.

Untuk mencoba secara lokal, cukup sajikan folder ini dengan server statis apa saja, misalnya
`npx serve .`, lalu buka `http://localhost:3000`.

## 3. Mode simulasi

- Buka `.../?demo=1`, atau kosongkan `SUPABASE_URL`/`SUPABASE_PUBLISHABLE_KEY` di `config.js`.
- Simulasi berisi 7 hari data: satu hujan lebat, paket hilang, satu TX restart, satu periode Wi-Fi putus
  yang datanya masuk menyusul, dan beberapa sensor gagal terbaca. Paket baru ditambahkan tiap 30 detik.
- Mode ini selalu berlabel **"Data simulasi"** di bawah bar atas dan **"[Simulasi]"** di judul tab. File CSV-nya diberi awalan `SIMULASI_`.
- Tambahkan `&suasana=` untuk melihat kondisi tertentu kapan saja, misalnya `.../?demo=1&suasana=hujan-lebat`. Pilihannya
  `cerah`, `mendung`, `hujan`, `hujan-lebat`, `malam`, `gelap`, dan `kosong` (tidak ada paket baru).
- Jika Supabase gagal dihubungi, halaman **tidak** beralih ke simulasi diam-diam. Halaman menampilkan pesan
  error, mencoba lagi tiap 30 detik, dan memberi tautan untuk membuka simulasi secara sengaja.

**Melihat node lain.** `.../?node=TEST` menampilkan data dengan `node_id` `TEST` (misalnya dari program tes RX),
dengan label di bawah bar atas. Halaman utama tetap hanya menampilkan `NODE_ID` dari `config.js`.

## Susunan halaman

| Bagian | Isi |
|---|---|
| Bar atas | Nama stasiun, tombol ke tiap bagian, unduh CSV, dan daftar peringatan |
| Ringkasan | Kondisi cuaca dan cahaya, alat ukur suhu, dan empat kartu: hujan, kelembapan, kualitas LoRa, tekanan |
| Riwayat | Grafik satu parameter, serta nilai terkecil dan terbesar tiap parameter |
| Jaringan | Paket langsung, susulan, dan hilang; kejadian 24 jam; komponen TX, RX, dan server |
| Data | Seluruh isi paket terakhir, dan tabel baris mentah |

Pilihan "Hari ini", "24 jam", dan "7 hari" di Riwayat berlaku untuk grafik, jumlah paket, tabel, dan CSV. Kartu di
Ringkasan tidak ikut berubah. Diagram batang memakai satu batang per jam, per hari pada rentang 7 hari, atau per
10 menit jika datanya masih kurang dari 4 jam. Rentang 7 hari berarti hari ini dan 6 hari kalender sebelumnya,
supaya jumlah hujan per hari utuh.

**Alat ukur suhu.** Skalanya 15 sampai 45 °C. Garis oranye adalah rentang suhu hari ini. Jika suhu di luar skala,
jarum berhenti di ujung, tetapi angkanya tetap nilai asli.

**Kartu.**

- **Hujan hari ini:** satu batang per jam.
- **Kelembapan:** rata-rata tiap 20 menit selama 24 jam. Sumbernya hanya DHT22, karena BMP280 tidak mengukur kelembapan.
- **Kualitas LoRa:** angkanya paket hilang dalam 24 jam. Garisnya 60 paket terakhir; oranye berarti hilang.
- **Tekanan:** satu titik per jam selama 24 jam. "Stabil" berarti berubah kurang dari 0,5 hPa dalam 3 jam.

**Kondisi cuaca.** Perkiraan dari sensor hujan dan cahaya pada paket terakhir. Warna latar, ikon, dan efek latar
mengikuti kondisi yang sama. Syaratnya diperiksa dari atas:

| Kondisi | Syarat |
|---|---|
| Tidak ada data | Tidak ada paket baru lebih dari 3 menit |
| Hujan lebat | `rain_rate_mmh` lebih dari 20 |
| Hujan | `rain_rate_mmh` lebih dari 0. Nilai ini jumlah 60 menit terakhir, jadi bertahan sampai 1 jam setelah hujan berhenti. |
| Cahaya tidak terbaca | `lux` kosong |
| Cerah | Cahaya Terang |
| Mendung / Redup | Cahaya Redup, pukul 07.00-17.00 / di luar jam itu |
| Gelap / Malam | Cahaya Gelap, pukul 07.00-17.00 / di luar jam itu |

**Cahaya BH1750.** Gelap di bawah `LUX_DARK` (10 lux), Terang mulai `LUX_BRIGHT` (10.000 lux), di antaranya Redup.
Saat cahaya turun, statusnya baru berganti setelah nilainya 10% di bawah batas (9 dan 9.000 lux), supaya tidak
bolak-balik di dekat batas. Skalanya logaritmik.

Ubah `LUX_DARK` dan `LUX_BRIGHT` di `config.js` sesuai posisi sensor. Sensor di dalam ruangan, misalnya, bisa
tetap "Redup" sepanjang siang.

**Gerakan.** Hanya `transform` dan `opacity` yang dianimasikan, dan hujan digambar di satu canvas.

- Jumlah garis hujan mengikuti `rain_rate_mmh`, dan lebih sedikit di HP.
- Gerakan latar berhenti saat tab tidak dibuka, saat Ringkasan tidak terlihat, dan saat tidak ada data.
- Jika pengaturan "kurangi gerakan" di perangkat aktif, halaman langsung menampilkan hasil akhirnya.
- Browser yang tidak mendukung efek kaca mendapat panel dengan latar lebih pekat.

**Data terbaru** dikelompokkan per sensor seperti halaman lokal di TX (`192.168.4.1`). Tombol **Salin** menyalinnya
sebagai teks.

- **Jumlah tip** dihitung dari `rain_today_mm` dibagi `RAIN_MM_PER_TIP` di `config.js`. Ubah angka itu jika kalibrasi
  di firmware TX berubah.
- **Interval** dan **Paket berikut** diperkirakan dari jarak antarpaket terakhir.
- GPIO, mode reed, tip tanpa RTC, dan jumlah paket terkirim hanya ada di halaman TX, karena tidak dikirim ke server.

## Sensor

| Sensor | Yang diukur | Kolom |
|---|---|---|
| BMP280 | Suhu dan tekanan | `temp_bme`, `pressure_hpa` |
| DHT22 | Suhu pembanding dan kelembapan | `temp_dht`, `hum_dht` |
| BH1750 | Cahaya | `lux` |
| Penakar hujan | Curah hujan | `rain_today_mm`, `rain_rate_mmh` |

Nama kolom `temp_bme` dipertahankan karena dikirim firmware RX dan sudah dipakai tabel Supabase. Kolom `hum_bme`
selalu `null`, karena BMP280 tidak mengukur kelembapan. Di CSV, suhu BMP280 bernama `temp_bmp`.

## Status TX dan RX

Alat tidak mengirim laporan status, jadi status **disimpulkan dari paket** (`deviceStatus` di `js/calc.js`):

| Komponen | Dasar penilaian |
|---|---|
| BMP280, DHT22, BH1750, penakar hujan | Kolomnya terisi atau `null` pada paket terakhir. Penakar yang macet tetap terbaca 0. |
| RTC DS3231 | Selisih `received_at` dan `measured_at` pada 30 paket terakhir |
| Radio LoRa | RSSI, SNR, dan paket hilang dalam 1 jam |
| Wi-Fi dan antrean kirim | Data masih masuk, serta jumlah data susulan |
| SD card | Tidak bisa disimpulkan dari paket, jadi selalu "Tidak dipantau" |

Jika tidak ada paket lebih dari 3 menit, semua komponen menjadi "Tidak ada data". Dari data ini TX mati, RX mati,
dan Wi-Fi putus tidak bisa dibedakan.

## Program Arduino

Program TX dan RX ada di `firmware/`, satu folder untuk tiap alat.

| Folder | Papan di Arduino IDE |
|---|---|
| `Faturahman_TX_R6_4_JamOtomatis` | ESP32S3 Dev Module |
| `Faturahman_RX_R6_JamOtomatis` | ESP32 Dev Module (DevKit V1) |

1. Pasang paket papan Arduino ESP32 2.0.17 dan pustaka LoRa 0.8.0 (Sandeep Mistry). TX juga memakai
   DHT sensor library 1.4.6, Adafruit BMP280 2.6.8, Adafruit Unified Sensor 1.1.15, Adafruit BusIO 1.17.0,
   BH1750 1.3.0, dan RTClib 2.1.4.
2. Di kedua folder, salin `Private.example.h` menjadi `Private.h`, lalu isi. TX hanya butuh sandi hotspot. RX juga
   butuh nama dan sandi Wi-Fi serta token perangkat.
3. Buka berkas `.ino`, pilih papannya, lalu upload.

`Private.h` diabaikan Git karena repositori ini publik. Jangan menaruh sandi atau token di berkas lain.

TX mengirim data tiap 10 detik. Interval (10 sampai 60 detik), kalibrasi hujan, dan jam RTC diatur lewat hotspot
`Weather-B-TX`. Wi-Fi dan token diatur lewat hotspot `Weather-B-RX`. Halamannya sama-sama di `http://192.168.4.1`.

## 4. Cara uji

**Tes otomatis** (butuh Node 22.18 atau lebih baru, karena menjalankan file `.ts` langsung):

```bash
cd tests
npm install        # hanya untuk PGlite (Postgres WASM) di tes skema
npm test
```

Isi tesnya:

- `calc.test.mjs`: paket hilang dari lompatan seq, TX restart (seq turun atau sama), reset hujan pukul 00.00, hujan dan paket per hari,
  nilai null, format id-ID, CSV, peringatan, aktivitas, kondisi cuaca, status cahaya dan jeda batasnya, perubahan tekanan,
  dan isi data simulasi.
- `device.test.mjs`: status komponen TX/RX (normal, gagal, belum ada data, data basi), jam RTC, mutu sinyal,
  jejak 24 jam, dan interval paket.
- `source.test.mjs`: salinan data di memori sama dengan membaca seluruh tabel, termasuk saat Realtime putus, tab lama
  tidak dilihat, dan rentang 7 hari.
- `ingest.test.mjs`: Edge Function asli dengan PostgREST palsu. Mencakup 401, 400, 405, 413, data duplikat,
  satu data rusak di tengah kiriman, aturan `measured_at`, nilai di luar rentang, dan gangguan database (503).
- `schema.test.mjs`: `schema.sql` dijalankan dua kali di Postgres (PGlite). Mencakup izin `anon` dan
  `service_role`, RLS, dan hasil `readings_summary` yang dibandingkan dengan perhitungan JS.

**Uji Edge Function yang sudah di-deploy** (data memakai `node_id` `TEST`, jadi tidak tampil di dasbor):

```powershell
$env:DEVICE_TOKEN = 'token-anda'
powershell -ExecutionPolicy Bypass -File .\scripts\test-ingest.ps1
```

```bash
export DEVICE_TOKEN='token-anda'
bash scripts/test-ingest.sh
```

Kedua skrip mengirim 6 kasus: data valid, duplikat, batch dengan satu data rusak, token salah, JSON rusak,
dan tahun RTC 2000. Hasil tiap langkah ditulis LULUS atau GAGAL. Untuk mencoba skrip tanpa Supabase, jalankan
`node tests/mock-ingest-server.mjs`, lalu set `INGEST_URL=http://localhost:54321/functions/v1/ingest` dan
`DEVICE_TOKEN=token-uji-123`.

Untuk menghapus data uji, jalankan di SQL Editor: `delete from public.readings where node_id = 'TEST';`

## Catatan

- Waktu ditampilkan dalam WIB (Asia/Jakarta). Label sumbu waktu grafik mengikuti zona jam komputer, jadi
  buka dasbor di komputer yang memakai WIB.
- CSV memakai pemisah titik koma dan koma desimal, supaya langsung terbuka benar di Excel berbahasa Indonesia.
  Waktunya `measured_at_wib` dan `received_at_wib`.
- Halaman membutuhkan internet untuk memuat ECharts, supabase-js, dan font Inter dari CDN. Jika ECharts
  gagal dimuat, area grafik menampilkan pesan, sedangkan kartu dan tabel tetap berjalan.
- Kontrak lengkap untuk firmware ada di [docs/API.md](docs/API.md).
