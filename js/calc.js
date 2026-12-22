/*
 * Weather Station LoRa - perhitungan murni (tanpa DOM, tanpa jaringan).
 * Dipakai oleh browser (window.WSCalc) dan oleh tes Node (module.exports).
 * Semua waktu dalam milidetik epoch. Zona tampilan: Asia/Jakarta (UTC+7, tanpa DST).
 */
(function (root) {
  'use strict';

  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const WIB_OFFSET = 7 * HOUR;
  const LATE_MS = 5 * MIN;          // received_at - measured_at > 5 menit = data menyusul
  const STALE_MS = 3 * MIN;         // tidak ada data > 3 menit = basi
  const HEAVY_RAIN_MMH = 20;
  const LOSS_LIMIT_PCT = 5;
  const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

  const SENSORS = [
    { key: 'BME280', fields: ['temp_bme', 'hum_bme', 'pressure_hpa'] },
    { key: 'DHT22', fields: ['temp_dht', 'hum_dht'] },
    { key: 'BH1750', fields: ['lux'] },
  ];

  const NUM_FIELDS = ['temp_bme', 'hum_bme', 'pressure_hpa', 'temp_dht', 'hum_dht', 'lux',
    'dew_point', 'heat_index', 'rain_rate_mmh', 'rain_today_mm', 'rssi', 'snr'];

  /* ---------- Angka dan waktu ---------- */

  const nfCache = new Map();
  function nf(d) {
    if (!nfCache.has(d)) {
      nfCache.set(d, new Intl.NumberFormat('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d }));
    }
    return nfCache.get(d);
  }
  function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }

  /** 28.4 -> "28,4"; null -> "-" */
  function fmt(v, d = 1) {
    if (!isNum(v)) return '-';
    const s = nf(d).format(v);
    return s.replace('-', '\u2212');
  }
  /** Selisih bertanda: +0,6 / −0,6 / 0,0 */
  function fmtDelta(v, d = 1) {
    if (!isNum(v)) return '-';
    const r = Number(v.toFixed(d));
    if (r === 0) return nf(d).format(0);
    return (r > 0 ? '+' : '\u2212') + nf(d).format(Math.abs(r));
  }

  function wib(t) { return new Date(t + WIB_OFFSET); }
  function pad(n) { return String(n).padStart(2, '0'); }
  /** "14.05" */
  function hhmm(t) { const d = wib(t); return pad(d.getUTCHours()) + '.' + pad(d.getUTCMinutes()); }
  /** "14.05.30" */
  function hhmmss(t) { return hhmm(t) + '.' + pad(wib(t).getUTCSeconds()); }
  /** "22 Des" */
  function dayMonth(t) { const d = wib(t); return d.getUTCDate() + ' ' + BULAN[d.getUTCMonth()]; }
  /** "22 Des, 14.05" */
  function dateTime(t) { return dayMonth(t) + ', ' + hhmm(t); }
  /** "2026-12-22 14:05:30" (WIB) untuk CSV */
  function csvTime(t) {
    const d = wib(t);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' +
      pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
  }
  /** Awal hari (00.00 WIB) yang memuat t */
  function dayStart(t) { return Math.floor((t + WIB_OFFSET) / DAY) * DAY - WIB_OFFSET; }
  function dayKey(t) { return Math.floor((t + WIB_OFFSET) / DAY); }
  /** Awal jam (WIB dan UTC sama-sama selaras jam penuh) */
  function hourStart(t) { return Math.floor(t / HOUR) * HOUR; }

  /** "38 detik lalu", "12 menit lalu", "3 jam lalu", "2 hari lalu" */
  function ago(ms) {
    if (!isNum(ms)) return '-';
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return s + ' detik lalu';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' menit lalu';
    const h = Math.floor(m / 60);
    if (h < 48) return h + ' jam lalu';
    return Math.floor(h / 24) + ' hari lalu';
  }
  /** Durasi singkat: "47 menit", "2 jam 5 menit" */
  function duration(ms) {
    const m = Math.round(ms / MIN);
    if (m < 60) return m + ' menit';
    const h = Math.floor(m / 60), r = m % 60;
    return h + ' jam' + (r ? ' ' + r + ' menit' : '');
  }

  /* ---------- Rentang waktu ---------- */

  /** range: 'today' | '24h' | '7d' -> {from, to, bucketSec} */
  function rangeWindow(range, now) {
    let from;
    if (range === 'today') from = dayStart(now);
    else if (range === '7d') from = now - 7 * DAY;
    else from = now - DAY;
    const bucketSec = range === '7d' ? 1800 : 300;
    // "to" sedikit di depan: RTC TX bisa beberapa detik/menit lebih cepat dari server.
    return { from, to: now + 10 * MIN, bucketSec };
  }

  /* ---------- Baris data ---------- */

  /** Ubah baris mentah (string waktu) menjadi baris dengan t (ukur) dan rcv (terima) dalam ms. */
  function normalizeRow(r) {
    const o = Object.assign({}, r);
    o.t = typeof r.t === 'number' ? r.t : Date.parse(r.measured_at);
    o.rcv = typeof r.rcv === 'number' ? r.rcv : (r.received_at ? Date.parse(r.received_at) : o.t);
    for (const f of NUM_FIELDS) {
      if (f in o) o[f] = isNum(o[f]) ? o[f] : (o[f] == null ? null : (isNum(Number(o[f])) ? Number(o[f]) : null));
    }
    return o;
  }
  function isLate(r) { return isNum(r.rcv) && isNum(r.t) && r.rcv - r.t > LATE_MS; }

  /** Suhu/kelembapan: BME280, atau DHT22 jika BME280 null. */
  function pickTemp(r) {
    if (!r) return { v: null, src: null };
    if (isNum(r.temp_bme)) return { v: r.temp_bme, src: 'BME280' };
    if (isNum(r.temp_dht)) return { v: r.temp_dht, src: 'DHT22' };
    return { v: null, src: null };
  }
  function pickHum(r) {
    if (!r) return { v: null, src: null };
    if (isNum(r.hum_bme)) return { v: r.hum_bme, src: 'BME280' };
    if (isNum(r.hum_dht)) return { v: r.hum_dht, src: 'DHT22' };
    return { v: null, src: null };
  }
  /** Selisih terhadap 1 jam lalu dengan sensor yang sama. */
  function deltaSame(now, past, pick) {
    const a = pick(now), b = pick(past);
    if (!isNum(a.v) || !past) return null;
    const field = a.src === 'BME280' ? (pick === pickTemp ? 'temp_bme' : 'hum_bme') : (pick === pickTemp ? 'temp_dht' : 'hum_dht');
    return isNum(past[field]) ? a.v - past[field] : null;
  }

  /* ---------- Paket: hilang dan restart (dari lompatan seq) ---------- */

  /**
   * rows diurutkan menurut waktu ukur. seq naik 1 per paket yang dikirim TX.
   * seq melompat (5 -> 8)  => 2 paket hilang.
   * seq turun   (812 -> 0) => TX restart, TIDAK dihitung hilang.
   * seq sama               => diabaikan.
   */
  function analyzePackets(rows) {
    let received = 0, lost = 0, prev = null;
    const gaps = [], restarts = [];
    for (const r of rows) {
      received++;
      if (!isNum(r.seq)) continue;
      if (prev) {
        if (r.seq > prev.seq + 1) {
          const missing = r.seq - prev.seq - 1;
          lost += missing;
          gaps.push({ from: prev.t, to: r.t, missing, fromSeq: prev.seq, toSeq: r.seq });
        } else if (r.seq < prev.seq) {
          restarts.push({ t: r.t, fromSeq: prev.seq, toSeq: r.seq });
        }
      }
      prev = r;
    }
    const total = received + lost;
    return { received, lost, restarts, gaps, lossPct: total ? (lost / total) * 100 : null };
  }

  /* ---------- Hujan per jam dari kenaikan rain_today_mm ---------- */

  /**
   * points: [{t, rain}] urut waktu (rain = rain_today_mm, boleh null).
   * Kenaikan antar titik berurutan diberikan ke jam titik yang lebih baru.
   *  - Tanggal (WIB) berganti        -> penghitung direset 00.00, kenaikan = nilai baru.
   *  - Nilai turun pada hari yang sama -> penghitung direset (mis. TX restart), kenaikan = nilai baru.
   *  - Titik pertama hanya dihitung jika awal harinya ada di dalam rentang (baseline 0 pada 00.00).
   * Hasil: [{t: awal jam, mm: number|null}] untuk setiap jam di [from, to). null = tidak ada data di jam itu.
   */
  function hourlyRain(points, from, to) {
    const byHour = new Map();
    let prev = null;
    for (const p of points) {
      if (!isNum(p.rain)) continue;
      let inc = null;
      if (prev) {
        if (dayKey(p.t) !== dayKey(prev.t)) inc = p.rain;
        else if (p.rain < prev.rain) inc = p.rain;
        else inc = p.rain - prev.rain;
      } else if (dayStart(p.t) >= from) {
        inc = p.rain;
      }
      const h = hourStart(p.t);
      byHour.set(h, (byHour.get(h) || 0) + (inc || 0));
      prev = p;
    }
    const out = [];
    const end = Math.min(to, Date.now() + HOUR);
    for (let h = hourStart(from); h < end; h += HOUR) {
      const v = byHour.has(h) ? Math.round(byHour.get(h) * 100) / 100 : null;
      out.push({ t: h, mm: v });
    }
    // buang jam masa depan yang kosong di ujung
    while (out.length && out[out.length - 1].mm === null && out[out.length - 1].t > Date.now()) out.pop();
    return out;
  }

  /* ---------- Ringkasan per interval (cermin fungsi SQL readings_summary) ---------- */

  const AVG_FIELDS = ['temp_bme', 'hum_bme', 'pressure_hpa', 'temp_dht', 'hum_dht', 'lux', 'dew_point', 'heat_index', 'rssi', 'snr'];

  function effectiveBucket(from, to, bucketSec) {
    let b = Math.max(60, Math.min(Math.round(bucketSec || 300), 86400));
    const spanSec = Math.max(0, (to - from) / 1000);
    return Math.max(b, Math.ceil(spanSec / 1000));
  }

  /** rows urut waktu ukur. Hasil sama bentuknya dengan RPC readings_summary (t dalam ms). */
  function summarize(rows, from, to, bucketSec) {
    const b = effectiveBucket(from, to, bucketSec) * 1000;
    const map = new Map();
    let prevSeq = null;
    for (const r of rows) {
      if (r.t < from || r.t >= to) continue;
      const key = Math.floor(r.t / b) * b;
      let a = map.get(key);
      if (!a) {
        a = { t: key, n: 0, lost: 0, restarts: 0, late: 0, rain_today_last: null, rain_rate_max: null, _s: {}, _c: {} };
        map.set(key, a);
      }
      a.n++;
      for (const f of AVG_FIELDS) {
        if (isNum(r[f])) { a._s[f] = (a._s[f] || 0) + r[f]; a._c[f] = (a._c[f] || 0) + 1; }
      }
      if (isNum(r.rain_today_mm)) a.rain_today_last = r.rain_today_mm;
      if (isNum(r.rain_rate_mmh)) a.rain_rate_max = a.rain_rate_max === null ? r.rain_rate_mmh : Math.max(a.rain_rate_max, r.rain_rate_mmh);
      if (isNum(r.seq) && prevSeq !== null) {
        if (r.seq > prevSeq + 1) a.lost += r.seq - prevSeq - 1;
        else if (r.seq < prevSeq) a.restarts++;
      }
      if (isNum(r.seq)) prevSeq = r.seq;
      if (isLate(r)) a.late++;
    }
    return [...map.values()].sort((x, y) => x.t - y.t).map((a) => {
      const o = { t: a.t, n: a.n, lost: a.lost, restarts: a.restarts, late: a.late, rain_today_last: a.rain_today_last, rain_rate_max: a.rain_rate_max };
      for (const f of AVG_FIELDS) o[f] = a._c[f] ? Math.round((a._s[f] / a._c[f]) * 100) / 100 : null;
      return o;
    });
  }

  /** Isi interval kosong dengan null agar garis grafik terputus (bukan turun ke 0). */
  function fillBuckets(buckets, from, to, bucketSec) {
    const b = effectiveBucket(from, to, bucketSec) * 1000;
    const map = new Map(buckets.map((x) => [x.t, x]));
    const out = [];
    const end = Math.min(to, Date.now() + b);
    for (let t = Math.floor(from / b) * b; t < end; t += b) {
      out.push(map.get(t) || { t, n: 0 });
    }
    return out;
  }

  /** Total untuk panel Kualitas LoRa. */
  function totals(buckets) {
    let n = 0, lost = 0, restarts = 0, late = 0, rssiS = 0, rssiW = 0, snrS = 0, snrW = 0;
    for (const b of buckets) {
      if (!b.n) continue;
      n += b.n; lost += b.lost || 0; restarts += b.restarts || 0; late += b.late || 0;
      if (isNum(b.rssi)) { rssiS += b.rssi * b.n; rssiW += b.n; }
      if (isNum(b.snr)) { snrS += b.snr * b.n; snrW += b.n; }
    }
    return {
      received: n, lost, restarts, late,
      lossPct: n + lost ? (lost / (n + lost)) * 100 : null,
      rssiAvg: rssiW ? rssiS / rssiW : null,
      snrAvg: snrW ? snrS / snrW : null,
    };
  }

  /** Rata-rata (a - b) pada interval yang punya kedua nilai. */
  function meanDiff(buckets, fa, fb) {
    let s = 0, c = 0;
    for (const x of buckets) {
      if (isNum(x[fa]) && isNum(x[fb])) { s += x[fa] - x[fb]; c++; }
    }
    return c ? s / c : null;
  }

  /* ---------- Sensor ---------- */

  function sensorFailed(r, sensor) {
    return sensor.fields.some((f) => !isNum(r[f]));
  }

  /** Status tiap sensor dari paket terakhir dan jumlah gagal pada rows. */
  function sensorStatus(rows, latest) {
    return SENSORS.map((s) => {
      let fails = 0, lastFail = null;
      for (const r of rows) {
        if (sensorFailed(r, s)) { fails++; if (lastFail === null || r.t > lastFail) lastFail = r.t; }
      }
      return {
        key: s.key,
        ok: latest ? !sensorFailed(latest, s) : null,
        fails, lastFail, total: rows.length,
      };
    });
  }

  /* ---------- Peringatan dan aktivitas ---------- */

  /** Episode hujan lebat: baris berurutan dengan rain_rate_mmh > 20, jeda < 15 menit digabung. */
  function heavyRainEpisodes(rows) {
    const eps = [];
    let cur = null;
    for (const r of rows) {
      if (!isNum(r.rain_rate_mmh) || r.rain_rate_mmh <= HEAVY_RAIN_MMH) continue;
      if (cur && r.t - cur.end <= 15 * MIN) {
        cur.end = r.t;
        if (r.rain_rate_mmh > cur.peak) { cur.peak = r.rain_rate_mmh; cur.peakT = r.t; }
      } else {
        cur = { start: r.t, end: r.t, peak: r.rain_rate_mmh, peakT: r.t };
        eps.push(cur);
      }
    }
    return eps;
  }

  /**
   * Peringatan dari data. rows = baris 24 jam terakhir (urut waktu ukur).
   * level: 'warn' (oranye) | 'crit' (merah). Selalu disertai teks.
   */
  function alerts({ rows, latest, lastRcv, now }) {
    const list = [];
    if (isNum(lastRcv) && now - lastRcv > STALE_MS) {
      list.push({ level: 'crit', kind: 'stale', title: 'Tidak ada data masuk sejak ' + hhmm(lastRcv),
        detail: 'Sudah ' + duration(now - lastRcv) + '. Gangguan bisa di TX, RX, atau Wi-Fi.', t: lastRcv });
    }
    const eps = heavyRainEpisodes(rows);
    for (const e of eps.slice(-3).reverse()) {
      const ongoing = latest && isNum(latest.rain_rate_mmh) && latest.rain_rate_mmh > HEAVY_RAIN_MMH && latest.t === e.end;
      list.push({ level: 'crit', kind: 'rain',
        title: (ongoing ? 'Hujan lebat berlangsung, ' : 'Hujan lebat, puncak ') + fmt(e.peak) + ' mm/jam',
        detail: dayMonth(e.start) + ', ' + hhmm(e.start) + (e.end > e.start ? '\u2013' + hhmm(e.end) : '') + ' (batas 20 mm/jam)',
        t: e.peakT });
    }
    const pk = analyzePackets(rows);
    if (pk.lossPct !== null && pk.lossPct > LOSS_LIMIT_PCT) {
      list.push({ level: 'warn', kind: 'loss', title: 'Packet loss ' + fmt(pk.lossPct) + '% dalam 24 jam',
        detail: pk.lost + ' paket hilang dari ' + (pk.received + pk.lost) + ' (batas 5%)', t: now });
    }
    if (latest) {
      for (const s of SENSORS) {
        if (sensorFailed(latest, s)) {
          const miss = s.fields.filter((f) => !isNum(latest[f])).join(', ');
          list.push({ level: 'warn', kind: 'sensor', title: s.key + ' gagal terbaca',
            detail: 'Paket terakhir (' + hhmm(latest.t) + ') tanpa nilai ' + miss, t: latest.t });
        }
      }
    }
    return list;
  }

  /**
   * Aktivitas dari data: TX restart, data menyusul masuk, koneksi pulih.
   * rows = baris 24 jam terakhir (urut waktu ukur).
   */
  function activities(rows) {
    const ev = [];
    for (const r of analyzePackets(rows).restarts) {
      ev.push({ kind: 'restart', t: r.t, title: 'TX restart',
        detail: 'seq ' + r.fromSeq.toLocaleString('id-ID') + ' \u2192 ' + r.toSeq.toLocaleString('id-ID') + ', diukur ' + hhmm(r.t) });
    }
    // data menyusul: kelompokkan baris terlambat menurut waktu terima
    const late = rows.filter(isLate).sort((a, b) => a.rcv - b.rcv);
    let g = null;
    const groups = [];
    for (const r of late) {
      if (g && r.rcv - g.lastRcv <= 2 * MIN) {
        g.count++; g.lastRcv = r.rcv; g.minT = Math.min(g.minT, r.t); g.maxT = Math.max(g.maxT, r.t);
      } else {
        g = { count: 1, firstRcv: r.rcv, lastRcv: r.rcv, minT: r.t, maxT: r.t };
        groups.push(g);
      }
    }
    for (const x of groups) {
      ev.push({ kind: 'late', t: x.lastRcv, title: x.count + ' data menyusul masuk',
        detail: 'Diukur ' + hhmm(x.minT) + (x.maxT > x.minT ? '\u2013' + hhmm(x.maxT) : '') + ', diterima ' + hhmm(x.firstRcv) });
    }
    // jeda penerimaan > 3 menit lalu data masuk lagi
    const byRcv = rows.slice().sort((a, b) => a.rcv - b.rcv);
    for (let i = 1; i < byRcv.length; i++) {
      const gap = byRcv[i].rcv - byRcv[i - 1].rcv;
      if (gap > STALE_MS) {
        const at = byRcv[i].rcv;
        const backfill = late.some((r) => r.rcv >= at && r.rcv - at <= 2 * MIN);
        ev.push({ kind: backfill ? 'reconnect' : 'resume', t: at,
          title: backfill ? 'Koneksi pulih' : 'Data masuk lagi',
          detail: 'Setelah ' + duration(gap) + ' tanpa data (' + hhmm(byRcv[i - 1].rcv) + '\u2013' + hhmm(at) + ')' });
      }
    }
    return ev.sort((a, b) => b.t - a.t);
  }

  /* ---------- CSV ---------- */

  const CSV_COLS = ['node_id', 'seq', 'measured_at_wib', 'received_at_wib', 'temp_bme', 'hum_bme', 'pressure_hpa',
    'temp_dht', 'hum_dht', 'lux', 'dew_point', 'heat_index', 'rain_rate_mmh', 'rain_today_mm', 'rssi', 'snr', 'menyusul'];

  /** CSV dengan pemisah titik koma dan koma desimal (terbuka benar di Excel berbahasa Indonesia). */
  function toCsv(rows) {
    const esc = (s) => (/[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
    const num = (v) => (isNum(v) ? String(v).replace('.', ',') : '');
    const lines = [CSV_COLS.join(';')];
    for (const r of rows) {
      lines.push([
        esc(String(r.node_id ?? '')), isNum(r.seq) ? String(r.seq) : '', csvTime(r.t), isNum(r.rcv) ? csvTime(r.rcv) : '',
        num(r.temp_bme), num(r.hum_bme), num(r.pressure_hpa), num(r.temp_dht), num(r.hum_dht), num(r.lux),
        num(r.dew_point), num(r.heat_index), num(r.rain_rate_mmh), num(r.rain_today_mm), num(r.rssi), num(r.snr),
        isLate(r) ? 'ya' : 'tidak',
      ].join(';'));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  /* ---------- Rumus meteorologi (dipakai simulasi) ---------- */

  function dewPoint(t, rh) {
    if (!isNum(t) || !isNum(rh) || rh <= 0) return null;
    const a = 17.62, b = 243.12;
    const g = Math.log(rh / 100) + (a * t) / (b + t);
    return (b * g) / (a - g);
  }
  function heatIndex(t, rh) {
    if (!isNum(t) || !isNum(rh)) return null;
    const f = t * 9 / 5 + 32;
    let hi = 0.5 * (f + 61 + (f - 68) * 1.2 + rh * 0.094);
    if ((hi + f) / 2 >= 80) {
      hi = -42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh - 0.00683783 * f * f -
        0.05481717 * rh * rh + 0.00122874 * f * f * rh + 0.00085282 * f * rh * rh - 0.00000199 * f * f * rh * rh;
    }
    return ((hi - 32) * 5) / 9;
  }

  const api = {
    MIN, HOUR, DAY, LATE_MS, STALE_MS, HEAVY_RAIN_MMH, LOSS_LIMIT_PCT, SENSORS, NUM_FIELDS, CSV_COLS,
    isNum, fmt, fmtDelta, hhmm, hhmmss, dayMonth, dateTime, csvTime, dayStart, dayKey, hourStart, ago, duration,
    rangeWindow, normalizeRow, isLate, pickTemp, pickHum, deltaSame,
    analyzePackets, hourlyRain, effectiveBucket, summarize, fillBuckets, totals, meanDiff,
    sensorFailed, sensorStatus, heavyRainEpisodes, alerts, activities, toCsv, dewPoint, heatIndex,
  };
  root.WSCalc = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
