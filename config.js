/*
 * Konfigurasi dasbor. Aman untuk publik: publishable key hanya bisa MEMBACA tabel readings
 * (dibatasi GRANT + RLS di supabase/schema.sql). Jangan taruh DEVICE_TOKEN atau secret key di sini.
 *
 * Kosongkan SUPABASE_URL atau SUPABASE_PUBLISHABLE_KEY untuk memakai mode simulasi.
 * Mode simulasi juga bisa dibuka dengan menambahkan ?demo=1 di alamat halaman.
 */
window.WS_CONFIG = {
  STATION_NAME: 'Weather Station',
  STATION_LOCATION: '',
  NODE_ID: 'TX01',
  RAIN_MM_PER_TIP: 0.173, // kalibrasi penakar hujan, sama dengan di firmware TX
  // Batas status cahaya (lux). Sesuaikan dengan posisi sensor BH1750.
  LUX_DARK: 10,      // di bawah ini Gelap
  LUX_BRIGHT: 10000, // mulai dari ini Terang; di antaranya Redup
  SUPABASE_URL: 'https://ftwbhrkoxlhmljtyspjk.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_WkIvwhsuBFdS0gGL_HeaNw_t-oRuolT',
};
