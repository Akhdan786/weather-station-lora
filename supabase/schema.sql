-- =====================================================================
-- Weather Station LoRa - skema database Supabase
-- Jalankan seluruh file ini di Supabase Dashboard > SQL Editor.
-- Aman dijalankan lebih dari sekali (idempotent).
--
-- Proyek dibuat dengan "Grant API access to new tables automatically" MATI,
-- jadi semua izin ditulis eksplisit di bawah:
--   anon         : SELECT readings (+ policy RLS khusus SELECT), EXECUTE readings_summary
--   service_role : SELECT dan INSERT readings (dipakai Edge Function ingest)
--   anon TIDAK boleh INSERT, UPDATE, atau DELETE.
-- =====================================================================

-- ---------- Tabel ----------
create table if not exists public.readings (
  id             bigint generated always as identity primary key,
  node_id        text        not null,
  seq            integer     not null,
  measured_at    timestamptz not null,               -- waktu RTC DS3231 di TX
  received_at    timestamptz not null default now(), -- waktu masuk server
  temp_bme       real,
  hum_bme        real,
  pressure_hpa   real,
  temp_dht       real,
  hum_dht        real,
  lux            real,
  dew_point      real,
  heat_index     real,
  rain_rate_mmh  real,
  rain_today_mm  real,
  rssi           real,
  snr            real
);

comment on table public.readings is 'Paket sensor dari node TX (via RX LoRa). Kolom sensor null = sensor gagal terbaca.';
comment on column public.readings.temp_bme is 'Suhu BMP280 (nama kolom mengikuti firmware RX)';
comment on column public.readings.hum_bme is 'Selalu null: BMP280 tidak mengukur kelembapan';
comment on column public.readings.pressure_hpa is 'Tekanan BMP280';
comment on column public.readings.measured_at is 'Waktu pengukuran dari RTC DS3231 di TX';
comment on column public.readings.received_at is 'Waktu data masuk ke server (now())';

-- Kunci unik (node_id, measured_at): kiriman ulang dari RX diabaikan sebagai duplikat.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'readings_node_measured_key' and conrelid = 'public.readings'::regclass
  ) then
    alter table public.readings
      add constraint readings_node_measured_key unique (node_id, measured_at);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'readings_seq_nonneg' and conrelid = 'public.readings'::regclass
  ) then
    alter table public.readings add constraint readings_seq_nonneg check (seq >= 0);
  end if;
end $$;

-- Indeks (node_id, received_at) dari versi lama tidak dipakai lagi. Menghapusnya menghemat ruang penyimpanan.
drop index if exists public.readings_node_received_idx;

-- ---------- Izin tabel ----------
grant usage on schema public to anon, service_role;

-- Cabut semua dulu agar hasilnya pasti, walau pernah ada GRANT lain sebelumnya.
revoke all on table public.readings from anon, authenticated;
grant select on table public.readings to anon;

revoke all on table public.readings from service_role;
grant select, insert on table public.readings to service_role;

-- ---------- Row Level Security ----------
alter table public.readings enable row level security;

drop policy if exists "readings_select_anon" on public.readings;
create policy "readings_select_anon"
  on public.readings
  for select
  to anon
  using (true);
-- Tidak ada policy INSERT/UPDATE/DELETE untuk anon -> ditolak.
-- service_role melewati RLS (bawaan Supabase), dibatasi oleh GRANT di atas.

-- ---------- Fungsi ringkasan untuk grafik ----------
-- Merangkum data per interval agar 7 hari muat dalam satu request (< 1000 baris).
-- Interval otomatis diperbesar jika hasilnya akan melebihi 1000 baris.
-- lost/restarts dihitung dari lompatan seq: seq naik > 1 = paket hilang,
-- seq turun atau sama = TX restart (tidak dihitung hilang).
drop function if exists public.readings_summary(text, timestamptz, timestamptz, integer);

create function public.readings_summary(
  p_node_id        text,
  p_from           timestamptz,
  p_to             timestamptz,
  p_bucket_seconds integer default 300
)
returns table (
  bucket           timestamptz,
  n                integer,
  temp_bme         double precision,
  hum_bme          double precision,
  pressure_hpa     double precision,
  temp_dht         double precision,
  hum_dht          double precision,
  lux              double precision,
  dew_point        double precision,
  heat_index       double precision,
  rssi             double precision,
  snr              double precision,
  rain_today_last  double precision,
  rain_rate_max    double precision,
  lost             integer,
  restarts         integer,
  late             integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  with params as (
    select greatest(
             greatest(60, least(coalesce(p_bucket_seconds, 300), 86400)),
             ceil(greatest(extract(epoch from (p_to - p_from)), 0) / 1000.0)::integer
           ) as b
  ),
  src as (
    select r.*,
           lag(r.seq) over (order by r.measured_at, r.id) as prev_seq
    from public.readings r
    where r.node_id = p_node_id
      and r.measured_at >= p_from
      and r.measured_at <  p_to
  )
  select
    to_timestamp(floor(extract(epoch from s.measured_at) / p.b) * p.b) as bucket,
    count(*)::integer                                    as n,
    round(avg(s.temp_bme)::numeric, 2)::double precision     as temp_bme,
    round(avg(s.hum_bme)::numeric, 2)::double precision      as hum_bme,
    round(avg(s.pressure_hpa)::numeric, 2)::double precision as pressure_hpa,
    round(avg(s.temp_dht)::numeric, 2)::double precision     as temp_dht,
    round(avg(s.hum_dht)::numeric, 2)::double precision      as hum_dht,
    round(avg(s.lux)::numeric, 2)::double precision          as lux,
    round(avg(s.dew_point)::numeric, 2)::double precision    as dew_point,
    round(avg(s.heat_index)::numeric, 2)::double precision   as heat_index,
    round(avg(s.rssi)::numeric, 2)::double precision         as rssi,
    round(avg(s.snr)::numeric, 2)::double precision          as snr,
    round(((array_agg(s.rain_today_mm order by s.measured_at desc, s.id desc)
       filter (where s.rain_today_mm is not null))[1])::numeric, 2)::double precision as rain_today_last,
    round(max(s.rain_rate_mmh)::numeric, 2)::double precision as rain_rate_max,
    coalesce(sum(case when s.seq > s.prev_seq + 1 then s.seq - s.prev_seq - 1 else 0 end), 0)::integer as lost,
    (count(*) filter (where s.seq <= s.prev_seq))::integer as restarts,
    (count(*) filter (where s.received_at - s.measured_at > interval '5 minutes'))::integer as late
  from src s
  cross join params p
  group by 1
  order by 1;
$$;

comment on function public.readings_summary(text, timestamptz, timestamptz, integer)
  is 'Ringkasan readings per interval untuk grafik dasbor (rata-rata, hujan terakhir, paket hilang, restart, data menyusul).';

revoke all on function public.readings_summary(text, timestamptz, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.readings_summary(text, timestamptz, timestamptz, integer) to anon, service_role;

-- ---------- Realtime ----------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'readings'
     ) then
    alter publication supabase_realtime add table public.readings;
  end if;
end $$;

-- ---------- Pemeriksaan cepat (opsional, jalankan terpisah) ----------
-- select grantee, privilege_type from information_schema.role_table_grants
--   where table_schema = 'public' and table_name = 'readings' order by 1, 2;
-- select * from pg_publication_tables where tablename = 'readings';
-- Hapus data uji:  delete from public.readings where node_id = 'TEST';
--   (jalankan sebagai postgres di SQL Editor; service_role sengaja tidak diberi DELETE)
