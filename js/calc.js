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
  const WEAK_RSSI = -118;            // dBm, di bawah ini sinyal sangat lemah
  const LOSS_LIMIT_PCT = 5;
  const STEADY_HPA = 0.5;            // perubahan tekanan 3 jam di bawah ini disebut stabil
  const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

  // BMP280 mengukur suhu dan tekanan saja; kelembapan hanya dari DHT22.
  // Suhu BMP280 tersimpan di kolom `temp_bme`: nama itu dikirim firmware RX dan dipakai tabel di Supabase.
  // Kolom `hum_bme` selalu kosong dan tidak dibaca.
  const SENSORS = [
    { key: 'BMP280', fields: ['temp_bme', 'pressure_hpa'] },
    { key: 'DHT22', fields: ['temp_dht', 'hum_dht'] },
    { key: 'BH1750', fields: ['lux'] },
  ];
  const FIELD_NAME = { temp_bme: 'suhu', pressure_hpa: 'tekanan', temp_dht: 'suhu', hum_dht: 'kelembapan', lux: 'cahaya' };

  const NUM_FIELDS = ['temp_bme', 'pressure_hpa', 'temp_dht', 'hum_dht', 'lux',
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
  /** Awal interval sepanjang step (10 menit, 1 jam, atau 1 hari WIB) yang memuat t */
  function slotStart(t, step) { return Math.floor((t + WIB_OFFSET) / step) * step - WIB_OFFSET; }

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
    if (h >= 48) return Math.floor(h / 24) + ' hari';
    return h + ' jam' + (r ? ' ' + r + ' menit' : '');
  }

  /** Jam saja bila masih hari yang sama dengan now, selain itu tanggal dan jam. */
  function when(t, now) { return dayKey(t) === dayKey(now) ? hhmm(t) : dateTime(t); }

  /* ---------- Rentang waktu ---------- */

  /** range: 'today' | '24h' | '7d' -> {from, to, bucketSec} */
  function rangeWindow(range, now) {
    let from;
    if (range === 'today') from = dayStart(now);
    else if (range === '7d') from = dayStart(now) - 6 * DAY; // hari kalender penuh, supaya jumlah per hari utuh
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

  /** Suhu dari BMP280, atau DHT22 jika BMP280 gagal. */
  function pickTemp(r) {
    if (!r) return { v: null, src: null };
    if (isNum(r.temp_bme)) return { v: r.temp_bme, src: 'BMP280' };
    if (isNum(r.temp_dht)) return { v: r.temp_dht, src: 'DHT22' };
    return { v: null, src: null };
  }
  /** Titik embun dan suhu terasa: nilai dari TX, atau dihitung dari DHT22 (rumus yang sama) jika TX tidak mengirimnya. */
  function pickDew(r) { return !r ? null : isNum(r.dew_point) ? r.dew_point : dewPoint(r.temp_dht, r.hum_dht); }
  function pickHeat(r) { return !r ? null : isNum(r.heat_index) ? r.heat_index : heatIndex(r.temp_dht, r.hum_dht); }
  /* ---------- Paket: hilang dan restart (dari lompatan seq) ---------- */

  /**
   * rows diurutkan menurut waktu ukur. seq naik 1 per paket yang dikirim TX.
   * seq melompat (5 -> 8)  => 2 paket hilang.
   * seq turun atau sama (812 -> 0, 1 -> 1) => TX restart, TIDAK dihitung hilang.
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
        } else if (r.seq < prev.seq || (r.seq === prev.seq && r.t > prev.t)) {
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
   * step mengganti panjang interval (bawaan 1 jam; DAY = hari WIB).
   */
  function hourlyRain(points, from, to, step = HOUR) {
    const floor = (t) => slotStart(t, step);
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
      const h = floor(p.t);
      byHour.set(h, (byHour.get(h) || 0) + (inc || 0));
      prev = p;
    }
    const out = [];
    const end = Math.min(to, Date.now() + step);
    for (let h = floor(from); h < end; h += step) {
      const v = byHour.has(h) ? Math.round(byHour.get(h) * 100) / 100 : null;
      out.push({ t: h, mm: v });
    }
    // buang jam masa depan yang kosong di ujung
    while (out.length && out[out.length - 1].mm === null && out[out.length - 1].t > Date.now()) out.pop();
    return out;
  }

  /* ---------- Ringkasan per interval (cermin fungsi SQL readings_summary) ---------- */

  const AVG_FIELDS = ['temp_bme', 'pressure_hpa', 'temp_dht', 'hum_dht', 'lux', 'dew_point', 'heat_index', 'rssi', 'snr'];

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
        else if (r.seq <= prevSeq) a.restarts++;
      }
      if (isNum(r.seq)) prevSeq = r.seq;
      if (isLate(r)) a.late++;
    }
    const r2 = (v) => (v === null ? null : Math.round(v * 100) / 100);
    return [...map.values()].sort((x, y) => x.t - y.t).map((a) => {
      const o = { t: a.t, n: a.n, lost: a.lost, restarts: a.restarts, late: a.late, rain_today_last: r2(a.rain_today_last), rain_rate_max: r2(a.rain_rate_max) };
      for (const f of AVG_FIELDS) o[f] = a._c[f] ? r2(a._s[f] / a._c[f]) : null;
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

  /**
   * Sesuaikan jendela grafik dengan data yang ada: sumbu mulai dari data pertama. Data yang masih
   * pendek (< 4 jam) dirangkum per 2 menit, dan diagram batangnya per 10 menit, agar bentuknya terlihat.
   * barStep = panjang satu batang: 10 menit, 1 jam, atau 1 hari untuk rentang 7 hari.
   */
  function fitWindow(w, buckets, rows24, range, now) {
    const first = buckets.length ? buckets[0].t : null;
    const short = first !== null && range !== '7d' && now - first <= 4 * HOUR;
    const barStep = short ? 10 * MIN : range === '7d' ? DAY : HOUR;
    const viewFrom = first !== null && first > w.from + HOUR ? slotStart(first, short ? 10 * MIN : HOUR) : w.from;
    if (!short) return { w, buckets, viewFrom, barStep };
    return { w: Object.assign({}, w, { bucketSec: 120 }), buckets: summarize(rows24, w.from, w.to, 120), viewFrom, barStep };
  }

  /** Paket per interval step: [{t, direct, late, lost}] dari from sampai to, interval kosong ikut dengan nilai 0. */
  function packetBars(buckets, from, to, step) {
    const map = new Map();
    for (let t = slotStart(from, step); t <= to; t += step) map.set(t, { t, direct: 0, late: 0, lost: 0 });
    for (const b of buckets) {
      const a = map.get(slotStart(b.t, step));
      if (!a || !b.n) continue;
      const late = b.late || 0;
      a.direct += b.n - late; a.late += late; a.lost += b.lost || 0;
    }
    return [...map.values()];
  }

  /** Total paket, RSSI, dan SNR dari ringkasan. */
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

  /* ---------- Sensor ---------- */

  function sensorFailed(r, sensor) {
    return sensor.fields.some((f) => !isNum(r[f]));
  }

  /** Selisih paket terakhir dengan ms sebelumnya (median ±5 menit), atau null bila belum ada pembanding. */
  function hourChange(rows, latest, pick, ms = HOUR) {
    const v = latest ? pick(latest) : null;
    if (!isNum(v)) return null;
    const at = latest.t - ms;
    const old = median(rows.filter((r) => Math.abs(r.t - at) <= 5 * MIN).map(pick).filter(isNum));
    return old === null ? null : v - old;
  }

  /** Kata untuk sebuah perubahan; lebih kecil dari steady disebut stabil. */
  function trendWord(v, steady) { return Math.abs(v) < steady ? 'Stabil' : v > 0 ? 'Naik' : 'Turun'; }

  /* ---------- Cahaya dan kondisi cuaca ---------- */

  const LIGHT = { dark: 'Gelap', dim: 'Redup', bright: 'Terang' };
  /**
   * Status cahaya. limits: {dark, bright} dalam lux, dari config.js; prev = status sebelumnya (boleh null).
   * Status baru turun setelah nilainya 10% di bawah batas, supaya tidak bolak-balik di dekat batas.
   */
  function lightStatus(lux, prev, limits) {
    if (!isNum(lux)) return null;
    const at = (limit, held) => lux >= (held ? limit * 0.9 : limit);
    if (at(limits.bright, prev === 'bright')) return 'bright';
    return at(limits.dark, prev === 'bright' || prev === 'dim') ? 'dim' : 'dark';
  }

  /**
   * Status cahaya sekarang dari rangkaian paket, jadi hasilnya sama di semua browser dan setelah dimuat ulang.
   * {status, since}: status null = lux paket terakhir kosong; since null = awalnya tidak terlihat di data.
   * Jeda data lebih dari 15 menit dianggap mulai baru.
   */
  function lightNow(rows, limits) {
    let status = null, since = null, last = null, blank = null;
    for (const r of rows) {
      if (!isNum(r.lux)) { if (blank === null) blank = r.t; continue; }
      const joined = last !== null && r.t - last <= 15 * MIN, now = lightStatus(r.lux, joined ? status : null, limits);
      if (!joined) since = null; else if (now !== status) since = r.t;
      status = now; last = r.t; blank = null;
    }
    return blank === null ? { status, since } : { status: null, since: last === null ? null : blank };
  }

  /** Posisi lux pada skala logaritmik 0 sampai 100.000 lux, dalam persen. 0 lux ada di ujung kiri. */
  function luxPos(lux) { return Math.max(0, Math.min(100, Math.log10(1 + Math.max(0, lux)) * 20)); }

  /** Pukul 07.00 sampai sebelum 17.00 WIB. */
  function isDay(t) { const h = wib(t).getUTCHours(); return h >= 7 && h < 17; }

  const CONDITION = { none: 'Tidak ada data', storm: 'Hujan lebat', rain: 'Hujan', unread: 'Cahaya tidak terbaca', clear: 'Cerah', cloudy: 'Mendung', dim: 'Redup', dark: 'Gelap', night: 'Malam' };
  /** Kondisi cuaca dari paket terakhir. Urutannya penting: data basi, hujan, lalu cahaya. light = hasil lightNow().status. */
  function condition(latest, { stale, light, day }) {
    if (!latest || stale) return 'none';
    if (latest.rain_rate_mmh > HEAVY_RAIN_MMH) return 'storm';
    if (latest.rain_rate_mmh > 0) return 'rain';
    if (!light) return 'unread';
    if (light === 'bright') return 'clear';
    if (light === 'dim') return day ? 'cloudy' : 'dim';
    return day ? 'dark' : 'night';
  }

  /** Awal hujan yang masih berlangsung: paket pertama dengan rain_rate_mmh > 0. null bila awalnya tidak terlihat di data. */
  function rainSince(rows) {
    let since = null, prev = null;
    for (const r of rows) {
      if (!isNum(r.rain_rate_mmh)) continue;
      const gap = prev ? r.t - prev.t : Infinity;
      if (!(r.rain_rate_mmh > 0)) since = null;
      else if (prev && prev.rain_rate_mmh > 0) { if (gap > HOUR) since = null; } // nilainya jumlah 60 menit, jadi jeda di bawah 1 jam masih hujan yang sama
      else since = gap <= 10 * MIN ? r.t : null;
      prev = r;
    }
    return since;
  }

  /** Waktu hujan terakhir: paket terakhir yang menambah rain_today_mm. null bila tidak ada kenaikan yang terlihat. */
  function lastRain(rows) {
    let prev = null, at = null;
    for (const r of rows) {
      if (!isNum(r.rain_today_mm)) continue;
      if (prev) { // hari berganti atau penghitung turun: mulai dari 0 lagi, sama dengan hourlyRain
        const base = dayKey(prev.t) === dayKey(r.t) && r.rain_today_mm >= prev.rain_today_mm ? prev.rain_today_mm : 0;
        if (r.rain_today_mm > base) at = r.t;
      }
      prev = r;
    }
    return at;
  }

  /** Sejumlah count paket terakhir, dari lama ke baru: true = diterima, false = hilang (lompatan seq). */
  function lastPackets(rows, count) {
    const out = [];
    for (let i = rows.length - 1; i >= 0 && out.length < count; i--) {
      out.push(true);
      let gap = i ? rows[i].seq - rows[i - 1].seq - 1 : 0; // negatif bila TX restart
      while (gap-- > 0 && out.length < count) out.push(false);
    }
    return out.reverse();
  }

  /** Jarak antarpaket yang biasa (ms), dari paket-paket terakhir. Paket hilang ikut diperhitungkan. */
  function packetInterval(rows) {
    const d = [];
    for (let i = Math.max(1, rows.length - 20); i < rows.length; i++) {
      const n = rows[i].seq - rows[i - 1].seq;
      if (n > 0) d.push((rows[i].t - rows[i - 1].t) / n);
    }
    return d.length ? Math.round(median(d) / 1000) * 1000 : null;
  }

  /**
   * Batas sumbu y untuk data yang rentangnya sempit: kelipatan tick, paling sedikit selebar span, dan selalu memuat lo..hi.
   * null jika rentang data melebihi span (skala otomatis sudah cukup).
   */
  function axisRange(lo, hi, span, tick, cap) {
    if (hi - lo > span) return null;
    let min = Math.floor(lo / tick) * tick, max = Math.ceil(hi / tick) * tick;
    while (max - min < span) {
      if ((cap && max >= cap) || lo - min <= max - hi) min -= tick;
      else max += tick;
    }
    return { min, max, interval: tick };
  }

  /** Posisi v pada skala {lo, hi}, 0\u2013100. Nilai di luar skala berhenti di ujung. */
  function gaugePct(v, s) { return Math.max(0, Math.min(100, ((v - s.lo) / (s.hi - s.lo)) * 100)); }

  /** Mutu sinyal LoRa SF10 (batas demodulasi sekitar -15 dB SNR). */
  function signalLevel(rssi, snr) {
    if (!isNum(rssi)) return { bars: 0, text: '-' };
    let bars = rssi >= -90 ? 4 : rssi >= -105 ? 3 : rssi >= WEAK_RSSI ? 2 : 1;
    if (isNum(snr)) { if (snr < -12) bars = 1; else if (snr < -7) bars = Math.min(bars, 2); }
    return { bars, text: ['', 'Sangat lemah', 'Lemah', 'Cukup', 'Kuat'][bars] };
  }

  /* ---------- Status komponen TX dan RX ---------- */

  const RAIN = { key: 'RAIN', fields: ['rain_today_mm'] };

  /** 24 kotak jam bergulir (lama -> baru): jumlah paket, hilang, menyusul, dan gagal per sensor. */
  function hourlyHealth(rows, now) {
    const out = [];
    for (let i = 23; i >= 0; i--) {
      out.push({ from: now - (i + 1) * HOUR, to: now - i * HOUR, n: 0, lost: 0, late: 0, fail: { BMP280: 0, DHT22: 0, BH1750: 0, RAIN: 0 } });
    }
    let prev = null;
    for (const r of rows) {
      const i = Math.min(23, Math.floor((r.t - (now - DAY)) / HOUR)); // RTC sedikit lebih cepat -> jam terakhir
      if (i >= 0) {
        const b = out[i];
        b.n++;
        if (isLate(r)) b.late++;
        for (const s of [...SENSORS, RAIN]) if (sensorFailed(r, s)) b.fail[s.key]++;
        if (prev !== null && isNum(r.seq) && r.seq > prev + 1) b.lost += r.seq - prev - 1;
      }
      if (isNum(r.seq)) prev = r.seq;
    }
    return out;
  }

  function median(list) {
    if (!list.length) return null;
    const a = list.slice().sort((x, y) => x - y), m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  /**
   * Jam RTC TX dibanding jam server, dari 30 paket terakhir.
   * Jeda terkecil dipakai karena jeda kirim hanya bisa menambah, tidak mengurangi.
   */
  function clockStatus(rows) {
    const d = rows.slice(-30).filter((r) => isNum(r.rcv) && isNum(r.t)).map((r) => r.rcv - r.t);
    if (!d.length) return { state: 'wait', offset: null };
    const min = Math.min(...d);
    if (min < -30 * 1000) return { state: 'fast', offset: min };
    if (min > 2 * MIN) return { state: 'behind', offset: min };
    return { state: 'ok', offset: min };
  }

  function shortDur(ms) {
    const s = Math.round(Math.abs(ms) / 1000);
    return s < 90 ? s + ' detik' : duration(Math.abs(ms));
  }

  /**
   * Status TX, RX, dan server, DISIMPULKAN dari data yang masuk (alat tidak mengirim laporan status).
   * state: ok | warn | crit | idle (tidak ada data terbaru) | wait (belum pernah ada paket) | na (tidak bisa dipantau)
   * rows = baris 24 jam terakhir, urut waktu ukur.
   */
  function deviceStatus({ rows, latest, lastRcv, now, conn, error }) {
    const wait = !latest;
    const blind = wait && !!error; // halaman tidak bisa bertanya ke server, jadi keadaan alat tidak diketahui
    const stale = !wait && isNum(lastRcv) && now - lastRcv > STALE_MS;
    const L = latest || {};
    const health = hourlyHealth(rows, now);
    const failCount = (k) => health.reduce((s, b) => s + b.fail[k], 0);

    // Tanpa data terbaru, status lama tidak boleh tampil seolah masih berlaku.
    const settle = (c) => {
      if (wait) return Object.assign(c, { state: blind ? 'idle' : 'wait', label: blind ? 'Tidak diketahui' : 'Belum ada data', detail: c.role });
      if (stale) return Object.assign(c, { state: 'idle', label: 'Tidak ada data', detail: c.state === 'wait' ? c.role : 'Terakhir ' + c.label.toLowerCase() + ', ' + when(L.t, now) });
      return c;
    };
    const sensor = (key, name, role, s, okLabel) => {
      const bad = sensorFailed(L, s), n = failCount(key);
      return settle({ key, name, role, state: bad ? 'warn' : 'ok', label: bad ? 'Gagal' : okLabel || 'Normal',
        detail: n ? 'Gagal ' + n.toLocaleString('id-ID') + ' dari ' + rows.length.toLocaleString('id-ID') + ' paket' : role });
    };

    const ck = clockStatus(rows);
    const sig = signalLevel(L.rssi, L.snr);
    const [bmp, dht, bh] = SENSORS;
    const tx = [
      sensor('BMP280', 'BMP280', 'Suhu dan tekanan', bmp),
      sensor('DHT22', 'DHT22', 'Suhu dan kelembapan', dht),
      sensor('BH1750', 'BH1750', 'Cahaya', bh),
      sensor('RAIN', 'Penakar hujan', 'Curah hujan', RAIN, 'Terbaca'),
      settle({ key: 'RTC', name: 'RTC DS3231', role: 'Waktu ukur',
        state: ck.state === 'ok' ? 'ok' : ck.state === 'wait' ? 'wait' : 'warn',
        label: { ok: 'Normal', wait: 'Belum ada data', fast: 'Maju', behind: 'Terlambat' }[ck.state],
        detail: ck.state === 'wait' ? '' : 'Selisih ' + shortDur(ck.offset) + (ck.state === 'behind' ? ', atau data susulan' : ' dari server') }),
    ];

    const lossHour = health[23].n + health[23].lost ? (health[23].lost / (health[23].n + health[23].lost)) * 100 : null;
    const prompt = rows.slice(-60).filter((r) => !isLate(r)).map((r) => r.rcv - r.t);
    const delay = median(prompt);
    const late = rows.filter(isLate);
    const catching = late.some((r) => now - r.rcv < STALE_MS);
    const lateText = late.length ? late.length.toLocaleString('id-ID') + ' data susulan' : 'Tidak ada data susulan';
    const lossy = isNum(lossHour) && lossHour > 2 * LOSS_LIMIT_PCT;
    const rx = [
      settle({ key: 'LORA', name: 'Radio LoRa', role: 'Penerima paket TX',
        state: !isNum(L.rssi) ? 'na' : sig.bars <= 1 || lossy ? 'warn' : 'ok',
        label: !isNum(L.rssi) ? 'Tidak dilaporkan' : lossy && sig.bars > 1 ? 'Paket hilang' : 'Sinyal ' + sig.text.toLowerCase(),
        detail: isNum(lossHour) ? 'Hilang ' + fmt(lossHour, 0) + '% dalam 1 jam' : 'Penerima paket TX' }),
      settle({ key: 'WIFI', name: 'Wi-Fi', role: 'Koneksi internet', state: 'ok', label: 'Tersambung',
        detail: isNum(delay) ? 'Jeda kirim ' + shortDur(Math.max(0, delay)) : 'Data diterima server' }),
      settle({ key: 'QUEUE', name: 'Antrean kirim', role: 'Data tertunda saat Wi-Fi putus',
        state: 'ok', label: catching ? 'Mengirim susulan' : 'Normal', detail: lateText }),
      { key: 'SD', name: 'SD card', role: 'Cadangan data', state: 'na', label: 'Tidak dipantau', detail: 'Tidak dikirim RX' },
    ];

    const server = [
      { key: 'DB', name: 'Database', role: 'Supabase', state: error ? 'crit' : conn ? 'ok' : 'wait',
        label: error ? 'Gagal' : conn === 'sim' ? 'Simulasi' : conn ? 'Terhubung' : 'Menghubungkan',
        detail: error ? 'Dicoba ulang tiap 30 detik' : rows.length.toLocaleString('id-ID') + ' paket dalam 24 jam' },
      { key: 'PUSH', name: 'Pembaruan', role: 'Server ke halaman ini', state: conn === 'polling' ? 'warn' : conn ? 'ok' : 'wait',
        label: conn === 'realtime' ? 'Realtime' : conn === 'polling' ? 'Tiap 30 detik' : conn === 'sim' ? 'Simulasi' : 'Menghubungkan',
        detail: conn === 'polling' ? 'Realtime terputus' : 'Data tampil otomatis' },
    ];

    const overall = (list, okText) => {
      if (blind) return { state: 'idle', label: 'Tidak diketahui' };
      if (wait) return { state: 'wait', label: 'Belum ada data' };
      if (stale) return { state: 'idle', label: 'Tidak ada data' };
      const bad = list.filter((c) => c.state === 'warn' || c.state === 'crit').length;
      return bad ? { state: 'warn', label: bad + ' gangguan' } : { state: 'ok', label: okText };
    };
    return {
      wait, stale, signal: wait || stale ? { bars: 0, text: '-' } : sig, delay,
      tx: Object.assign(overall(tx, 'Aktif'), { parts: tx }),
      rx: Object.assign(overall(rx, 'Aktif'), { parts: rx }),
      server: { state: error ? 'crit' : conn ? 'ok' : 'wait', label: error ? 'Gagal' : conn ? 'Aktif' : 'Menghubungkan', parts: server },
    };
  }

  /** Nilai terkecil dan terbesar sebuah kolom. */
  function minMax(rows, pick) {
    let lo = Infinity, hi = -Infinity;
    for (const r of rows) { const v = pick(r); if (isNum(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    return lo <= hi ? { lo, hi } : null;
  }

  /* ---------- Peringatan dan kejadian ---------- */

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
      list.push({ level: 'crit', kind: 'stale', title: 'Tidak ada data sejak ' + when(lastRcv, now),
        detail: duration(now - lastRcv) + '. Periksa TX, RX, dan Wi-Fi.', t: lastRcv });
    }
    const rain = heavyRainEpisodes(rows).pop();
    if (rain && latest && rain.end === latest.t) { // masih berlangsung; yang sudah lewat masuk daftar kejadian
      list.push({ level: 'crit', kind: 'rain', title: 'Hujan lebat ' + fmt(rain.peak) + ' mm/jam',
        detail: 'Sejak ' + hhmm(rain.start) + '. Batas ' + HEAVY_RAIN_MMH + ' mm/jam.', t: rain.peakT });
    }
    const pk = analyzePackets(rows);
    if (pk.lossPct !== null && pk.lossPct > LOSS_LIMIT_PCT) {
      list.push({ level: 'warn', kind: 'loss', title: 'Packet loss ' + fmt(pk.lossPct) + '% (24 jam)',
        detail: pk.lost.toLocaleString('id-ID') + ' dari ' + (pk.received + pk.lost).toLocaleString('id-ID') + ' paket hilang. Batas 5%.', t: now });
    }
    const boots = pk.restarts.filter((r) => now - r.t <= HOUR);
    if (boots.length >= 3) {
      list.push({ level: 'warn', kind: 'restart', title: 'TX restart ' + boots.length + ' kali dalam 1 jam',
        detail: 'Periksa catu daya TX.', t: boots[boots.length - 1].t });
    }
    if (latest) {
      for (const s of SENSORS) {
        if (sensorFailed(latest, s)) {
          const miss = s.fields.filter((f) => !isNum(latest[f])).map((f) => FIELD_NAME[f]).join(' dan ');
          list.push({ level: 'warn', kind: 'sensor', title: s.key + ' gagal',
            detail: 'Paket terakhir tanpa ' + miss, t: latest.t });
        }
      }
    }
    return list;
  }

  /**
   * Kejadian dari data: TX restart, data susulan, koneksi pulih.
   * rows = baris 24 jam terakhir (urut waktu ukur).
   */
  function activities(rows, now) {
    const ev = [];
    // paket pertama setelah lama kosong (jeda di awal jendela 24 jam tidak terlihat dari selisih antarpaket)
    if (rows.length && isNum(now) && rows[0].t - (now - DAY) > HOUR) {
      ev.push({ kind: 'start', t: rows[0].t, title: 'Data mulai masuk', detail: 'Paket ' + (isNum(rows[0].seq) ? rows[0].seq.toLocaleString('id-ID') : '-') });
    }
    for (const e of heavyRainEpisodes(rows)) {
      ev.push({ kind: 'rain', t: e.peakT, title: 'Hujan lebat, puncak ' + fmt(e.peak) + ' mm/jam', detail: hhmm(e.start) + '\u2013' + hhmm(e.end) });
    }
    // restart yang berdekatan (jarak <= 1 jam) menjadi satu kejadian
    const boots = [];
    for (const r of analyzePackets(rows).restarts) {
      const last = boots[boots.length - 1];
      if (last && r.t - last.to <= HOUR) { last.n++; last.to = r.t; } else boots.push({ n: 1, from: r.t, to: r.t, r });
    }
    for (const x of boots) {
      ev.push(x.n > 1
        ? { kind: 'restart', t: x.to, title: 'TX restart ' + x.n + ' kali', detail: hhmm(x.from) + '\u2013' + hhmm(x.to) }
        : { kind: 'restart', t: x.to, title: 'TX restart', detail: 'No. ' + x.r.fromSeq.toLocaleString('id-ID') + ' \u2192 ' + x.r.toSeq.toLocaleString('id-ID') });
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
      ev.push({ kind: 'late', t: x.lastRcv, title: x.count.toLocaleString('id-ID') + ' data susulan',
        detail: 'Diukur ' + hhmm(x.minT) + (x.maxT > x.minT ? '\u2013' + hhmm(x.maxT) : '') });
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
          detail: 'Terputus ' + duration(gap) + ' (' + hhmm(byRcv[i - 1].rcv) + '\u2013' + hhmm(at) + ')' });
      }
    }
    return ev.sort((a, b) => b.t - a.t);
  }

  /* ---------- CSV ---------- */

  const CSV_COLS = ['node_id', 'seq', 'measured_at_wib', 'received_at_wib', 'temp_bmp', 'pressure_hpa',
    'temp_dht', 'hum_dht', 'lux', 'dew_point', 'heat_index', 'rain_rate_mmh', 'rain_today_mm', 'rssi', 'snr', 'menyusul'];

  /** CSV dengan pemisah titik koma dan koma desimal (terbuka benar di Excel berbahasa Indonesia). */
  function toCsv(rows) {
    const esc = (s) => (/[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
    const num = (v) => (isNum(v) ? String(v).replace('.', ',') : '');
    const lines = [CSV_COLS.join(';')];
    for (const r of rows) {
      lines.push([
        esc(String(r.node_id ?? '')), isNum(r.seq) ? String(r.seq) : '', csvTime(r.t), isNum(r.rcv) ? csvTime(r.rcv) : '',
        num(r.temp_bme), num(r.pressure_hpa), num(r.temp_dht), num(r.hum_dht), num(r.lux),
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
    MIN, HOUR, DAY, LATE_MS, STALE_MS, HEAVY_RAIN_MMH, WEAK_RSSI, LOSS_LIMIT_PCT, STEADY_HPA, SENSORS, NUM_FIELDS, CSV_COLS, LIGHT, CONDITION,
    isNum, fmt, fmtDelta, hhmm, hhmmss, dayMonth, dateTime, csvTime, when, dayStart, dayKey, hourStart, slotStart, ago, duration,
    rangeWindow, normalizeRow, isLate, pickTemp, pickDew, pickHeat,
    analyzePackets, hourlyRain, effectiveBucket, summarize, fitWindow, fillBuckets, packetBars, totals, hourChange,
    sensorFailed, heavyRainEpisodes, alerts, activities, toCsv, dewPoint, heatIndex,
    lightStatus, lightNow, luxPos, isDay, condition, rainSince, lastRain, lastPackets, trendWord, packetInterval, axisRange, gaugePct, signalLevel, hourlyHealth, clockStatus, deviceStatus, minMax,
  };
  root.WSCalc = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
