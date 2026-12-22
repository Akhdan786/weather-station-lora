/*
 * Weather Station LoRa - sumber data.
 * SupabaseSource dan SimSource punya antarmuka yang sama:
 *   latest(), lastReceived(), near(target, windowMs), summary(from, to, bucketSec),
 *   page(from, to, {asc, offset, limit, columns}), all(from, to, columns, onProgress),
 *   subscribe(onChange, onConn), kind
 * Waktu masuk/keluar dalam ms; baris dinormalisasi oleh WSCalc.normalizeRow (t = ukur, rcv = terima).
 */
(function (root) {
  'use strict';
  const C = root.WSCalc;
  const PAGE_MAX = 1000;          // batas baris per request Supabase (default)
  const POLL_MS = 30 * 1000;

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
      this.pollTimer = null;
      this.lastSeen = null;
    }

    async run(builder) {
      let res;
      try { res = await builder; } catch (e) { throw explain(e); }
      if (res.error) throw explain(res.error);
      return res.data;
    }

    base(columns) {
      return this.sb.from('readings').select(columns || '*').eq('node_id', this.node);
    }

    async latest() {
      const d = await this.run(this.base().order('measured_at', { ascending: false }).limit(1));
      return d && d[0] ? C.normalizeRow(d[0]) : null;
    }

    async lastReceived() {
      const d = await this.run(this.base('received_at,measured_at').order('received_at', { ascending: false }).limit(1));
      return d && d[0] ? Date.parse(d[0].received_at) : null;
    }

    /** Baris terakhir dengan measured_at di (target - windowMs, target]. */
    async near(target, windowMs) {
      const d = await this.run(this.base()
        .lte('measured_at', iso(target)).gt('measured_at', iso(target - windowMs))
        .order('measured_at', { ascending: false }).limit(1));
      return d && d[0] ? C.normalizeRow(d[0]) : null;
    }

    async summary(from, to, bucketSec) {
      const d = await this.run(this.sb.rpc('readings_summary', {
        p_node_id: this.node, p_from: iso(from), p_to: iso(to), p_bucket_seconds: bucketSec,
      }));
      return (d || []).map((b) => Object.assign({}, b, { t: Date.parse(b.bucket) }));
    }

    async page(from, to, opts) {
      const o = Object.assign({ asc: true, offset: 0, limit: 25, columns: '*' }, opts);
      const d = await this.run(this.base(o.columns)
        .gte('measured_at', iso(from)).lt('measured_at', iso(to))
        .order('measured_at', { ascending: o.asc }).order('id', { ascending: o.asc })
        .range(o.offset, o.offset + o.limit - 1));
      return (d || []).map(C.normalizeRow);
    }

    /** Semua baris dalam rentang, diambil per 1000 baris (pagination). */
    async all(from, to, columns, onProgress) {
      const out = [];
      for (let offset = 0; ; offset += PAGE_MAX) {
        const part = await this.page(from, to, { asc: true, offset, limit: PAGE_MAX, columns });
        out.push(...part);
        if (onProgress) onProgress(out.length);
        if (part.length < PAGE_MAX) break;
        if (offset > 200000) break; // pengaman
      }
      return out;
    }

    /**
     * Realtime untuk INSERT baru. Jika kanal belum/tidak tersambung, polling tiap 30 detik.
     * onChange(reason) dipanggil saat ada kemungkinan data baru; onConn('realtime'|'polling').
     */
    subscribe(onChange, onConn) {
      const startPolling = () => {
        if (this.pollTimer) return;
        onConn('polling');
        this.pollTimer = setInterval(async () => {
          try {
            const last = await this.lastReceived();
            if (last !== this.lastSeen) { this.lastSeen = last; onChange('poll'); }
          } catch (e) {
            onChange('poll-error');
          }
        }, POLL_MS);
      };
      const stopPolling = () => {
        if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
      };
      startPolling();
      try {
        this.channel = this.sb.channel('readings-' + this.node)
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'readings', filter: 'node_id=eq.' + this.node },
            () => onChange('realtime'))
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') {
              stopPolling();
              onConn('realtime');
              onChange('resync'); // ambil yang mungkin terlewat selama putus
            } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
              startPolling();
            }
          });
      } catch (e) {
        startPolling();
      }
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
    async near(target, windowMs) {
      for (let i = this.rows.length - 1; i >= 0; i--) {
        const r = this.rows[i];
        if (r.t <= target) return r.t > target - windowMs ? r : null;
      }
      return null;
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
