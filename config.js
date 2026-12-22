/*
 * Konfigurasi dasbor. Aman untuk publik: publishable key hanya bisa MEMBACA tabel readings
 * (dibatasi GRANT + RLS di supabase/schema.sql). Jangan taruh DEVICE_TOKEN atau secret key di sini.
 *
 * Kosongkan SUPABASE_URL atau SUPABASE_PUBLISHABLE_KEY untuk memakai mode simulasi.
 * Mode simulasi juga bisa dibuka dengan menambahkan ?demo=1 di alamat halaman.
 */
window.WS_CONFIG = {
  STATION_NAME: 'Weather Station Kelompok B',
  STATION_LOCATION: '',
  NODE_ID: 'TX01',
  SUPABASE_URL: 'https://ftwbhrkoxlhmljtyspjk.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_WkIvwhsuBFdS0gGL_HeaNw_t-oRuolT',
};
