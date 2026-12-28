/*
 * Weather Station LoRa - sumber data.
 * SupabaseSource dan SimSource punya antarmuka yang sama:
 *   latest(), lastReceived(), summary(from, to, bucketSec),
 *   page(from, to, {asc, offset, limit, columns}), all(from, to, columns, onProgress),
 *   subscribe(onChange, onConn), kind
 * SupabaseSource menyimpan data 24 jam di memori: sync() memuatnya sekali, lalu hanya mengambil baris baru.
 * Waktu masuk/keluar dalam ms; baris dinormalisasi oleh WSCalc.normalizeRow (t = ukur, rcv = terima).
 */
(function (root) {
  'use strict';
  const C = root.WSCalc;
  const PAGE_MAX = 1000;          // batas baris per request Supabase (default)
  const POLL_MS = 30 * 1000;
  const SYNC_MS = 5 * C.MIN;      // jeda pencocokan dengan tabel, untuk baris yang tidak sampai lewat Realtime
  const RELOAD_MS = 12 * C.HOUR;  // tertinggal lebih lama dari ini: muat ulang 24 jam, bukan mengejar baris baru
  const WEEK_MS = C.HOUR;         // umur ringkasan 7 hari sebelum diambil lagi
  const COLS = 'id,node_id,seq,measured_at,received_at,rain_rate_mmh,temp_bme,pressure_hpa,temp_dht,hum_dht,lux,dew_point,heat_index,rain_today_mm,rssi,snr';

  const iso = (ms) => new Date(ms).toISOString();

  /** Ubah error Supabase/jaringan menjadi pesan yang jelas dalam bahasa Indonesia. */
  function explain(err) {
    const code = err && (err.code || '');
    const msg = String((err && (err.message || err)) || 'Kesalahan tidak dikenal');
    let text;
    if (code === 'PGRST205' || code === '42P01') text = 'Tabel readings belum ada. Jalankan supabase/schema.sql di SQL Editor Supabase.';
    else if (code === 'PGRST202' || code === '42883') text = 'Fungsi readings_summary belum ada. Jalankan ulang supabase/schema.sql.';
    else if (code === '42501') text = 'Izin baca ditolak (GRANT/RLS). Jalankan ulang supabase/schema.sql.';
    else if (/api key|apikey|jwt|unauthorized|401/i.test(msg)) text = 'Kunci API ditolak. Periksa SUPABASE_PUBLISHABLE_KEY di config.js.';
    else if (/failed to fetch|networkerror|load failed|network request failed|fetch/i.test(msg)) text = 'Tidak dapat menghubungi server Supabase. Periksa koneksi internet.';
    else text = msg;
    const e = new Error(text);
    e.code = code;
    e.raw = msg;
    return e;
  }

  /* ------------------------------------------------------------------ */

  class SupabaseSource {
    constructor(cfg) {
      this.kind = 'supabase';
      this.node = cfg.NODE_ID;
      if (!root.supabase || !root.supabase.createClient) {
        throw new Error('Pustaka supabase-js gagal dimuat dari CDN. Periksa koneksi internet lalu muat ulang halaman.');
      }
      this.sb = root.supabase.createClient(cfg.SUPABASE_URL.trim(), cfg.SUPABASE_PUBLISHABLE_KEY.trim(), {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      this.rows = [];         // urut waktu ukur; baris pertama boleh berasal dari sebelum coverFrom
      this.ids = new Set();
      this.coverFrom = null;  // sejak waktu ini semua baris ada di this.rows
      this.lastId = 0;        // id tertinggi yang sudah diambil dari tabel
      this.lastRcv = null;
      this.syncedAt = 0;
      this.syncing = null;
      this.dirty = false;
      this.week = null;       // ringkasan 7 hari dari server
      this.weekStale = false;
      this.channel = null;
      this.channelNo = 0;
      this.pollTimer = null;
      this.paused = false;
    }

    async run(builder) {
      let res;
      try { res = await builder; } catch (e) { throw explain(e); }
      if (res.error) throw explain(res.error);
      return res.data || [];
    }

    base(columns) {
      return this.sb.from('readings').select(columns || '*').eq('node_id', this.node);
    }

    /* ---------- Salinan data di memori ---------- */

    /** Tambahkan baris yang belum ada. Mengembalikan jumlahnya. */
    merge(raw) {
      let added = 0;
      for (const r of raw.map(C.normalizeRow)) {
        if (this.ids.has(r.id)) continue;
        this.ids.add(r.id);
        this.rows.push(r);
        added++;
        if (this.lastRcv === null || r.rcv > this.lastRcv) this.lastRcv = r.rcv;
        if (this.coverFrom !== null && r.t < this.coverFrom) this.weekStale = true;
      }
      if (added) this.rows.sort((a, b) => a.t - b.t || a.id - b.id);
      return added;
    }

    /** Buang baris yang lebih tua dari 25 jam, kecuali satu yang terakhir (dipakai menghitung paket hilang). */
    trim(now) {
      const cut = now - C.DAY - C.HOUR;
      if (this.coverFrom >= cut) return;
      const i = this.rows.findIndex((r) => r.t >= cut);
      const from = (i < 0 ? this.rows.length : i) - 1;
      if (from > 0) {
        this.rows = this.rows.slice(from);
        this.ids = new Set(this.rows.map((r) => r.id));
      }
      this.coverFrom = cut;
    }

    /** Samakan dengan tabel bila perlu. Mengembalikan jumlah baris yang baru diketahui. */
    sync(force) {
      const age = Date.now() - this.syncedAt;
      if (!force && !this.dirty && this.coverFrom !== null && age < SYNC_MS) return Promise.resolve(0);
      if (!this.syncing) {
        this.dirty = false;
        const job = this.coverFrom === null || age > RELOAD_MS ? this.loadDay() : this.loadNew();
        this.syncing = job
          .then((n) => { this.syncedAt = Date.now(); this.trim(this.syncedAt); return n; })
          .catch((e) => { this.dirty = true; throw e; })
          .finally(() => { this.syncing = null; });
      }
      return this.syncing;
    }

    async loadDay() {
      // id terbaru diambil lebih dulu, supaya baris yang masuk selama pemuatan terambil oleh loadNew berikutnya.
      const newest = (await this.run(this.base('id,received_at').order('id', { ascending: false }).limit(1)))[0];
      const from = Date.now() - C.DAY - 10 * C.MIN;
      const [before, day] = await Promise.all([
        this.run(this.base(COLS).lt('measured_at', iso(from)).order('measured_at', { ascending: false }).limit(1)),
        this.fetchAll(from, Date.now() + C.HOUR, COLS),
      ]);
      const lastId = newest ? newest.id : 0;
      const during = this.rows.filter((r) => r.id > lastId);
      this.rows = [];
      this.ids.clear();
      this.coverFrom = from;
      this.lastId = lastId;
      this.lastRcv = newest ? Date.parse(newest.received_at) : null;
      this.week = null;
      return this.merge([...before, ...day, ...during]);
    }

    async loadNew() {
      let added = 0;
      for (;;) {
        const part = await this.run(this.base(COLS).gt('id', this.lastId).order('id', { ascending: true }).limit(PAGE_MAX));
        added += this.merge(part);
        if (part.length) this.lastId = part[part.length - 1].id;
        if (part.length < PAGE_MAX) return added;
      }
    }

    covers(from) { return this.coverFrom !== null && from >= this.coverFrom; }
    inRange(from, to) { return this.rows.filter((r) => r.t >= from && r.t < to); }

    /* ---------- Bacaan untuk tampilan ---------- */

    async latest() { return this.rows.length ? this.rows[this.rows.length - 1] : null; }
    async lastReceived() { return this.lastRcv; }

    /** Hari ini dan 24 jam dihitung dari memori. 7 hari: bagian lama dari server, 24 jam terakhir dari memori. */
    async summary(from, to, bucketSec) {
      if (this.covers(from)) return C.summarize(this.rows, from, to, bucketSec);
      const key = from + '/' + bucketSec, age = this.week ? Date.now() - this.week.at : Infinity;
      if (!this.week || this.week.key !== key || age > WEEK_MS || (this.weekStale && age > SYNC_MS)) {
        this.weekStale = false;
        const at = Date.now();
        const d = await this.run(this.sb.rpc('readings_summary', {
          p_node_id: this.node, p_from: iso(from), p_to: iso(to), p_bucket_seconds: bucketSec,
        }));
        this.week = { key, at, buckets: d.map((b) => Object.assign({}, b, { t: Date.parse(b.bucket) })) };
      }
      const b = C.effectiveBucket(from, to, bucketSec) * 1000, edge = Math.ceil(this.coverFrom / b) * b;
      return [...this.week.buckets.filter((x) => x.t < edge),
        ...C.summarize(this.rows, from, to, bucketSec).filter((x) => x.t >= edge)];
    }

    async page(from, to, opts) {
      const o = Object.assign({ asc: true, offset: 0, limit: 25, columns: '*' }, opts);
      if (!o.asc && this.coverFrom !== null) {
        const near = this.inRange(Math.max(from, this.coverFrom), to).reverse();
        if (this.covers(from) || o.offset + o.limit <= near.length) return near.slice(o.offset, o.offset + o.limit);
      }
      return this.fetchPage(from, to, o);
    }

    async fetchPage(from, to, o) {
      const d = await this.run(this.base(o.columns)
        .gte('measured_at', iso(from)).lt('measured_at', iso(to))
        .order('measured_at', { ascending: o.asc }).order('id', { ascending: o.asc })
        .range(o.offset, o.offset + o.limit - 1));
      return d.map(C.normalizeRow);
    }

    /** Semua baris dalam rentang: dari memori jika tercakup, selain itu dari server. */
    async all(from, to, columns, onProgress) {
      if (!this.covers(from)) return this.fetchAll(from, to, columns, onProgress);
      const list = this.inRange(from, to);
      if (onProgress) onProgress(list.length);
      return list;
    }

    async fetchAll(from, to, columns, onProgress) {
      const get = (offset) => this.fetchPage(from, to, { asc: true, offset, limit: PAGE_MAX, columns });
      const out = await get(0);
      let more = out.length === PAGE_MAX;
      for (let offset = PAGE_MAX; more && offset < 200000; offset += 4 * PAGE_MAX) { // empat halaman sekaligus
        if (onProgress) onProgress(out.length);
        const parts = await Promise.all([0, 1, 2, 3].map((i) => get(offset + i * PAGE_MAX)));
        for (const part of parts) out.push(...part);
        more = parts[3].length === PAGE_MAX;
      }
      if (onProgress) onProgress(out.length);
      return out;
    }

    /* ---------- Realtime dan polling ---------- */

    /**
     * Realtime untuk INSERT baru: isi barisnya ikut di dalam pesan, jadi tidak perlu mengambil ulang.
     * Jika kanal belum/tidak tersambung, baris baru diambil tiap 30 detik.
     * onChange(reason) dipanggil saat ada data baru; onConn('realtime'|'polling').
     */
    subscribe(onChange, onConn) {
      this.onChange = onChange;
      this.onConn = onConn;
      this.connect();
    }

    startPolling() {
      if (this.pollTimer || this.paused) return;
      this.pollTimer = setInterval(async () => {
        this.onConn('polling');
        try {
          if (await this.sync(true)) this.onChange('poll');
        } catch (e) {
          this.onChange('poll-error');
        }
      }, POLL_MS);
    }
    stopPolling() {
      if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    }

    connect() {
      this.startPolling();
      try {
        const ch = this.sb.channel('readings-' + this.node + '-' + (++this.channelNo));
        this.channel = ch;
        ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'readings', filter: 'node_id=eq.' + this.node },
          (m) => {
            if (this.channel !== ch) return;
            if (m && m.new && m.new.id && m.new.measured_at) this.merge([m.new]);
            else this.dirty = true; // pesan tanpa isi baris: ambil dari tabel
            this.onChange('realtime');
          })
          .subscribe((status) => {
            if (this.channel !== ch) return; // kanal lama yang sudah diputus
            if (status === 'SUBSCRIBED') {
              this.stopPolling();
              this.onConn('realtime');
              this.dirty = true; // ambil yang mungkin terlewat selama putus
              this.onChange('resync');
            } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
              this.onConn('polling');
              this.startPolling();
            }
          });
      } catch (e) {
        this.onConn('polling');
      }
    }

    /** Tab tidak dilihat: putuskan Realtime dan polling supaya tidak memakai kuota. */
    pause() {
      if (this.paused) return;
      this.paused = true;
      this.stopPolling();
      const ch = this.channel;
      this.channel = null;
      if (ch) this.sb.removeChannel(ch);
    }
    resume() {
      if (!this.paused) return;
      this.paused = false;
      this.dirty = true;
      this.connect();
    }
  }

  /* ------------------------------------------------------------------ */

  class SimSource {
    constructor(cfg) {
      this.kind = 'sim';
      this.sim = root.WSSim.createSim({ nodeId: cfg.NODE_ID || 'TX01', now: Date.now() });
      this.rows = this.sim.rows; // urut waktu ukur, sudah dalam bentuk ternormalisasi
    }
    async latest() { return this.rows.length ? this.rows[this.rows.length - 1] : null; }
    async lastReceived() {
      let m = null;
      for (let i = this.rows.length - 1, k = 0; i >= 0 && k < 3000; i--, k++) {
        if (m === null || this.rows[i].rcv > m) m = this.rows[i].rcv;
      }
      return m;
    }

    inRange(from, to) { return this.rows.filter((r) => r.t >= from && r.t < to); }
    async summary(from, to, bucketSec) { return C.summarize(this.inRange(from, to), from, to, bucketSec); }
    async page(from, to, opts) {
      const o = Object.assign({ asc: true, offset: 0, limit: 25 }, opts);
      const list = this.inRange(from, to);
      if (!o.asc) list.reverse();
      return list.slice(o.offset, o.offset + o.limit);
    }
    async all(from, to, columns, onProgress) {
      const list = this.inRange(from, to);
      if (onProgress) onProgress(list.length);
      return list;
    }
    subscribe(onChange, onConn) {
      onConn('sim');
      setInterval(() => {
        const fresh = this.sim.advance(Date.now());
        if (fresh.length) onChange('sim');
      }, 1000);
    }
  }

  root.WSSource = { SupabaseSource, SimSource, explain };
})(typeof globalThis !== 'undefined' ? globalThis : this);
