# Weather Station LoRa – Dasbor

Dasbor web untuk Weather Station Kelompok B. Node TX (ESP32-S3) mengirim data sensor lewat LoRa 433 MHz ke
node RX. RX menyimpan data ke SD card lalu mengirimnya ke Supabase melalui Edge Function `ingest`.
Halaman ini memuat data 24 jam dari Supabase sekali, lalu menambahkan setiap data baru dari pesan Realtime tanpa
mengambil ulang. Jika Realtime putus, baris baru diambil tiap 30 detik. Tab yang tidak dilihat lebih dari 1 menit
berhenti memakai kuota, lalu menyusul saat dibuka lagi.

Tombol **Reset** memulai tampilan dari nol di browser yang menekannya. Data di Supabase tidak dihapus, dan
**Tampilkan semua** mengembalikannya.

Halaman ini memakai HTML, CSS, dan JavaScript biasa, tanpa build step. ECharts 5.6.0 dan
supabase-js 2.121.0 dimuat dari CDN jsDelivr dengan versi terkunci dan SRI.

```
index.html, config.js        halaman dan konfigurasi (path relatif, siap GitHub Pages)
css/style.css                gaya terang dan gelap
js/calc.js                   perhitungan: paket hilang, hujan per jam, status TX/RX, peringatan, CSV
js/sim.js                    generator data simulasi
js/source.js                 sumber data Supabase dan simulasi
js/app.js                    tampilan
supabase/schema.sql          tabel, izin, RLS, fungsi ringkasan, Realtime
supabase/functions/ingest/   Edge Function (satu file)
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
- Mode ini selalu berlabel **"Simulasi"** di bar atas dan **"Data simulasi"** di atas kartu. File CSV-nya diberi awalan `SIMULASI_`.
- Jika Supabase gagal dihubungi, halaman **tidak** beralih ke simulasi diam-diam. Halaman menampilkan pesan
  error, mencoba lagi tiap 30 detik, dan memberi tautan untuk membuka simulasi secara sengaja.

**Melihat node lain.** `.../?node=TEST` menampilkan data dengan `node_id` `TEST` (misalnya dari program tes RX),
dengan label di bar atas. Halaman utama tetap hanya menampilkan `NODE_ID` dari `config.js`.

## Susunan halaman

| Bagian | Isi |
|---|---|
| Menu kiri | Bagian halaman, lalu status TX, RX, dan server. Di HP menjadi laci. |
| Kartu | Nilai paket terakhir, alat ukur, dan perubahan terhadap 1 jam sebelumnya |
| Grafik | Satu parameter per tab. Suhu menampilkan BMP280 dan DHT22 sekaligus. |
| Rentang 24 jam | Nilai terkecil dan terbesar tiap parameter |
| Hujan dan paket | Curah hujan, bagian paket langsung/susulan/hilang, dan paket per jam |
| Data terbaru | Seluruh isi paket terakhir, dengan susunan halaman lokal di TX |
| Tabel data | Baris mentah dan unduhan CSV |
| Panel kanan | Notifikasi, kejadian, dan komponen TX/RX. Di layar sempit pindah ke atas tabel. |

Pilihan "Hari ini", "24 jam", dan "7 hari" berlaku untuk grafik, hujan, paket, tabel, dan CSV. Diagram batang
memakai satu batang per jam, per hari pada rentang 7 hari, atau per 10 menit jika datanya masih kurang dari 4 jam.
Rentang 7 hari berarti hari ini dan 6 hari kalender sebelumnya, supaya jumlah hujan per hari utuh.

**Data terbaru** dikelompokkan per sensor seperti halaman lokal di TX (`192.168.4.1`). Tombol **Salin** menyalinnya
sebagai teks.

- **Jumlah tip** dihitung dari `rain_today_mm` dibagi `RAIN_MM_PER_TIP` di `config.js`. Ubah angka itu jika kalibrasi
  di firmware TX berubah.
- **Interval** dan **Paket berikut** diperkirakan dari jarak antarpaket terakhir.
- GPIO, mode reed, tip tanpa RTC, dan jumlah paket terkirim hanya ada di halaman TX, karena tidak dikirim ke server.

**Alat ukur.** Zona merah berarti hujan di atas 20 mm/jam atau sinyal di bawah −118 dBm. Skala cahaya logaritmik
(1 sampai 100k lux), supaya ruangan gelap dan matahari terik sama-sama terbaca.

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

## 4. Cara uji

**Tes otomatis** (butuh Node 22.18 atau lebih baru, karena menjalankan file `.ts` langsung):

```bash
cd tests
npm install        # hanya untuk PGlite (Postgres WASM) di tes skema
npm test
```

Isi tesnya:

- `calc.test.mjs`: paket hilang dari lompatan seq, TX restart (seq turun atau sama), reset hujan pukul 00.00, hujan dan paket per hari,
  nilai null, format id-ID, CSV, peringatan, aktivitas, dan isi data simulasi.
- `device.test.mjs`: status komponen TX/RX (normal, gagal, belum ada data, data basi), jam RTC, mutu sinyal,
  jejak 24 jam, skala alat ukur, dan interval paket.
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
