# Panduan

Cara memasang database dan website, serta penjelasan angka yang tampil di website.

## Database Supabase

1. Buka SQL Editor, paste isi `supabase/schema.sql`, lalu klik Run. Boleh dijalankan lebih dari sekali. Setelah itu buka Database > Publications dan pastikan tabel `readings` tercentang di `supabase_realtime`.
2. Buat token acak untuk RX. Di PowerShell:

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | % { $_.ToString('x2') })
   ```

   Di bash cukup `openssl rand -hex 32`. Simpan hasilnya di Edge Functions > Secrets dengan nama `DEVICE_TOKEN`, lalu isi token yang sama di `Private.h` untuk RX.
3. Buka Edge Functions > Deploy a new function > Via Editor. Beri nama `ingest`, paste isi `supabase/functions/ingest/index.ts`, lalu Deploy. Di bagian Details, matikan "Enforce JWT verification", karena RX tidak login dan hanya membawa token tadi.
4. Buka Settings > API Keys dan pastikan secret key sudah ada. Kalau belum, fungsinya membalas error `server_misconfigured`.
5. Isi `SUPABASE_URL` dan `SUPABASE_PUBLISHABLE_KEY` di `config.js`. Keduanya aman dilihat orang karena hanya bisa membaca data.

Alamat fungsi mengikuti nama saat pertama kali dibuat, bukan nama yang tampil sekarang. Punya kami `clever-worker`, jadi alamatnya `https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker`. Kalau fungsinya dibuat ulang, ganti alamat itu di `Config.h` untuk RX dan di dua file dalam folder `scripts/`.

## GitHub Pages

1. Push semua file. `index.html` harus ada di folder paling luar.
2. Buka Settings > Pages, pilih "Deploy from a branch", branch `main`, folder `/ (root)`, lalu Save.
3. Tunggu sekitar 1 menit. Website muncul di `https://<user>.github.io/<repo>/`.

## Data simulasi

Tambahkan `?demo=1` di alamat website untuk membuka data simulasi selama 7 hari. Di halaman itu selalu ada tulisan "Data simulasi" supaya tidak tertukar dengan data asli.

Untuk melihat tampilan pada kondisi tertentu, tambahkan `&suasana=`, misalnya `?demo=1&suasana=hujan-lebat`. Pilihannya `cerah`, `mendung`, `hujan`, `hujan-lebat`, `malam`, `gelap`, dan `kosong`.

Alamat dengan `?node=TEST` menampilkan data percobaan yang dikirim memakai `node_id` `TEST`.

Kalau Supabase tidak bisa dihubungi, website menampilkan pesan error dan mencoba lagi tiap 30 detik. Website tidak pindah sendiri ke data simulasi.

## Kondisi cuaca

Kondisi cuaca diambil dari data terakhir dan dicek berurutan dari atas.

| Yang tampil | Syaratnya |
|---|---|
| Tidak ada data | tidak ada data masuk lebih dari 3 menit |
| Hujan lebat | hujan 60 menit terakhir lebih dari 20 mm |
| Hujan | hujan 60 menit terakhir lebih dari 0 mm |
| Cahaya tidak terbaca | BH1750 gagal dibaca |
| Cerah | cahaya terang |
| Mendung | cahaya redup, jam 07.00 sampai 17.00 |
| Redup | cahaya redup, di luar jam itu |
| Gelap | cahaya gelap, jam 07.00 sampai 17.00 |
| Malam | cahaya gelap, di luar jam itu |

Karena yang dihitung hujan 60 menit terakhir, tulisan "Hujan" bisa bertahan sampai 1 jam setelah hujan berhenti.

Cahaya disebut gelap di bawah 10 lux, terang mulai 10.000 lux, dan redup di antaranya. Saat cahaya turun, statusnya baru berganti setelah nilainya 10% di bawah batas, supaya tidak bolak-balik. Batasnya bisa diubah di `config.js` (`LUX_DARK` dan `LUX_BRIGHT`). Kalau BH1750 dipasang di dalam ruangan, siang hari pun bisa tetap terbaca redup.

## Angka di website

- Suhu diambil dari BMP280. Kalau BMP280 gagal dibaca, yang dipakai suhu DHT22. Garis oranye di alat ukur adalah suhu terendah sampai tertinggi hari ini.
- Hujan hari ini kembali ke 0 setelah jam 00.00, mengikuti jam di TX.
- Jumlah tip dihitung dari hujan hari ini dibagi `RAIN_MM_PER_TIP` di `config.js`. Kalau kalibrasi di TX diubah, angka ini juga harus diubah.
- Kualitas LoRa adalah persentase paket yang hilang dalam 24 jam, dihitung dari nomor urut paket yang lompat. Garis kecil di bawahnya adalah 60 paket terakhir, yang oranye berarti hilang.
- Tekanan disebut stabil kalau berubah kurang dari 0,5 hPa dalam 3 jam.
- Pilihan "Hari ini", "24 jam", dan "7 hari" berlaku untuk grafik, jumlah paket, tabel, dan CSV. Kartu di bagian atas tidak ikut berubah. "7 hari" berarti hari ini ditambah 6 hari sebelumnya.
- Grafik batang memakai satu batang per jam, atau satu batang per hari untuk pilihan "7 hari". Kalau datanya masih kurang dari 4 jam, satu batang berarti 10 menit.
- File CSV memakai titik koma dan koma desimal, jadi bisa langsung dibuka di Excel bahasa Indonesia.
- Semua jam memakai WIB, kecuali jam di bawah grafik yang mengikuti zona waktu laptop.

Kolom `temp_bme` berisi suhu BMP280. Namanya tidak kami ganti karena sudah dipakai di program RX dan tabel database. Kolom `hum_bme` selalu kosong.

Website memuat data 24 jam sekali di awal, setelah itu hanya menerima data baru. Kalau tab tidak dilihat lebih dari 1 menit, pembaruan berhenti dulu untuk menghemat kuota Supabase, lalu disusul saat tab dibuka lagi.

## Status TX dan RX

Alat tidak mengirim laporan status, jadi website memperkirakannya dari data yang masuk.

| Bagian | Dilihat dari |
|---|---|
| Sensor | nilainya ada atau kosong di data terakhir |
| RTC | selisih jam di TX dengan jam server |
| LoRa | RSSI, SNR, dan paket hilang selama 1 jam |
| Wi-Fi | data masih masuk, dan ada tidaknya data yang menyusul |
| SD card | tidak bisa dilihat dari data, jadi selalu "Tidak dipantau" |

Kalau tidak ada data lebih dari 3 menit, semuanya menjadi "Tidak ada data". Penyebabnya bisa TX mati, RX mati, atau Wi-Fi putus, dan itu tidak bisa dibedakan dari website. Rain gauge yang macet juga tidak ketahuan, karena tetap terbaca 0.

## Pengujian

Butuh Node 22.18 atau lebih baru.

```bash
cd tests
npm install
npm test
```

Yang diuji adalah perhitungan di website, status alat, pengambilan data, fungsi penerima data, dan tabel database.

Untuk mencoba kirim data ke Supabase dari PowerShell:

```powershell
$env:DEVICE_TOKEN = 'token-anda'
powershell -ExecutionPolicy Bypass -File .\scripts\test-ingest.ps1
```

Dari bash:

```bash
export DEVICE_TOKEN='token-anda'
bash scripts/test-ingest.sh
```

Datanya masuk sebagai `TEST`, jadi tidak muncul di halaman utama. Kalau sudah selesai, hapus lewat SQL Editor dengan `delete from public.readings where node_id = 'TEST';`.

Skrip itu juga bisa dicoba tanpa Supabase. Jalankan `node tests/mock-ingest-server.mjs`, lalu isi `INGEST_URL` dengan `http://localhost:54321/functions/v1/ingest` dan `DEVICE_TOKEN` dengan `token-uji-123`.
