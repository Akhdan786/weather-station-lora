/* Weather Station LoRa - logika tampilan dasbor */
(function () {
  'use strict';

  const C = window.WSCalc;
  const { HOUR, DAY, MIN } = C;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name) => '<svg class="ic" aria-hidden="true"><use href="#i-' + name + '"/></svg>';

  /* ---------- Konfigurasi dan mode ---------- */

  const cfg = Object.assign({
    STATION_NAME: 'Weather Station', STATION_LOCATION: '', NODE_ID: 'TX01', SUPABASE_URL: '', SUPABASE_PUBLISHABLE_KEY: '',
    LUX_DARK: 10, LUX_BRIGHT: 10000,
  }, window.WS_CONFIG || {});
  for (const k of Object.keys(cfg)) cfg[k] = String(cfg[k] == null ? '' : cfg[k]).trim();
  if (!cfg.NODE_ID) cfg.NODE_ID = 'TX01';
  const luxLimit = (v, dflt) => (v !== '' && C.isNum(Number(v)) ? Number(v) : dflt);
  const LUX = { dark: luxLimit(cfg.LUX_DARK, 10), bright: luxLimit(cfg.LUX_BRIGHT, 10000) };
  if (!(LUX.dark > 0 && LUX.dark < LUX.bright)) Object.assign(LUX, { dark: 10, bright: 10000 }); // batas terbalik: pakai nilai awal

  const params = new URLSearchParams(location.search);
  const configEmpty = !cfg.SUPABASE_URL || !cfg.SUPABASE_PUBLISHABLE_KEY;
  const DEMO = params.get('demo') === '1' || configEmpty;
  // ?node=TEST menampilkan node lain (misalnya data uji) tanpa mengubah halaman utama.
  const HOME_NODE = cfg.NODE_ID;
  const nodeParam = params.get('node');
  if (!DEMO && nodeParam && /^[A-Za-z0-9_-]{1,32}$/.test(nodeParam)) cfg.NODE_ID = nodeParam;
  const OTHER_NODE = cfg.NODE_ID !== HOME_NODE;

  const TABLE_PAGE = window.matchMedia('(max-width: 700px)').matches ? 10 : 20;
  const RETRY_MS = 30 * 1000;
  const HIDE_MS = 60 * 1000; // tab tidak dilihat selama ini: berhenti memperbarui
  const RANGE_TEXT = { today: 'Hari ini', '24h': '24 jam', '7d': '7 hari' };

  const RESET_KEY = 'ws-reset-' + (DEMO ? 'demo' : cfg.NODE_ID);

  const state = {
    reset: readReset(),     // {t, at}: hanya data yang diukur sejak t yang ditampilkan; at = saat tombol ditekan
    range: readPref('ws-range', ['today', '24h', '7d'], '24h'),
    param: readPref('ws-param', ['temp', 'hum', 'pres', 'rain', 'lux', 'rssi'], 'temp'),
    status: 'loading',      // loading | ready | empty | error
    error: null,            // Error terakhir (bisa ada bersamaan dengan data lama)
    errorAt: null,
    conn: null,             // realtime | polling | sim
    data: null,
    tablePage: 0,
    refreshing: false,
    pending: false,
    lastRefresh: 0,
    timer: null,
    retryTimer: null,
    hideTimer: null,
    stale: false,
    wx: 'none',             // kondisi cuaca yang sedang tampil, lihat WSCalc.condition
    icon: '',               // ikonnya: sama dengan wx, atau 'load' selama data dimuat
  };

  function readPref(key, allowed, dflt) {
    try { const v = localStorage.getItem(key); return allowed.includes(v) ? v : dflt; } catch (e) { return dflt; }
  }
  function readReset() {
    try {
      const r = JSON.parse(localStorage.getItem(RESET_KEY)), now = Date.now();
      return r && C.isNum(r.t) && C.isNum(r.at) && r.at <= now && r.t > now - 7 * DAY ? r : null;
    } catch (e) { return null; }
  }
  function writePref(key, v) { try { localStorage.setItem(key, v); } catch (e) { /* abaikan */ } }

  /* ---------- Sumber data ---------- */

  let src = null;
  let srcError = null;
  try {
    src = DEMO ? new window.WSSource.SimSource(cfg) : new window.WSSource.SupabaseSource(cfg);
    if (DEMO) window.WSSim.applyScene(src.sim, params.get('suasana'), Date.now());
  } catch (e) {
    srcError = e;
    state.status = 'error';
  }

  /* ---------- Penjadwalan pembaruan (maks. sekali per detik) ---------- */

  let introEnd = 0; // akhir animasi pembuka; pembaruan otomatis menunggunya supaya geraknya tidak tersendat
  function scheduleRefresh() {
    if (state.timer) return;
    const intro = () => introEnd - performance.now();
    const wait = Math.max(0, 1000 - (Date.now() - state.lastRefresh), intro());
    // Animasi pembuka bisa baru dimulai setelah jadwal ini dibuat, jadi diperiksa lagi saat waktunya tiba.
    state.timer = setTimeout(() => { state.timer = null; if (intro() > 0) scheduleRefresh(); else refresh(); }, wait);
  }

  async function refresh() {
    if (!src) return;
    if (state.refreshing) { state.pending = true; return; }
    state.refreshing = true;
    state.lastRefresh = Date.now();
    clearTimeout(state.retryTimer);
    try {
      if (src.sync) await src.sync();
      const now = Date.now();
      const w = C.rangeWindow(state.range, now), cut = state.reset ? state.reset.t : 0;
      const from24 = Math.max(now - DAY, cut), shortened = cut > w.from;
      w.from = Math.max(w.from, cut);
      const [last, lastRcv, buckets, rows24, table] = await Promise.all([
        src.latest(),
        src.lastReceived(),
        src.summary(w.from, w.to, w.bucketSec),
        src.all(from24, now + 10 * MIN),
        src.page(w.from, w.to, { asc: false, offset: state.tablePage * TABLE_PAGE, limit: TABLE_PAGE + 1 }),
      ]);
      const latest = last && last.t >= cut ? last : null;
      const view = C.fitWindow(w, buckets, rows24, state.range, now);
      if (shortened) view.viewFrom = C.slotStart(view.viewFrom, view.barStep); // sumbu waktu mulai di jam yang bulat
      state.data = { now, range: state.range, latest, lastRcv, rows24, table, ...view };
      state.status = latest ? 'ready' : 'empty';
      state.error = null;
    } catch (e) {
      console.error(e);
      state.error = e;
      state.errorAt = Date.now();
      if (!state.data) state.status = 'error';
      state.retryTimer = setTimeout(refresh, RETRY_MS);
    } finally {
      state.refreshing = false;
    }
    renderAll();
    if (state.pending) { state.pending = false; scheduleRefresh(); }
  }

  /* ---------- Render: kerangka ---------- */

  function renderFrame() {
    const name = cfg.STATION_NAME || 'Weather Station';
    $('stationName').textContent = name;
    $('place').textContent = cfg.STATION_LOCATION;
    $('place').hidden = !cfg.STATION_LOCATION;
    document.title = (DEMO ? '[Simulasi] ' : OTHER_NODE ? '[' + cfg.NODE_ID + '] ' : '') + name;
    if (DEMO || OTHER_NODE) {
      const home = '<a href="' + esc(location.pathname) + '">Lihat data stasiun</a>';
      $('modePill').hidden = false;
      $('modePill').textContent = DEMO ? 'Simulasi' : cfg.NODE_ID;
      $('modeBanner').hidden = false;
      $('modeBanner').innerHTML = DEMO
        ? '<strong>Data simulasi</strong>' + (configEmpty ? 'SUPABASE_URL atau SUPABASE_PUBLISHABLE_KEY di config.js kosong.' : home)
        : '<strong>Node ' + esc(cfg.NODE_ID) + '</strong>' + home;
    }
    $('tiles').innerHTML = PARAMS.map((p) => '<button type="button" data-param="' + p.key + '">' + p.name + '<span></span></button>').join('');
    for (const c of CARDS) {
      $(c.host).insertAdjacentHTML('beforeend', '<article class="card glass ' + c.key + '" id="card-' + c.key + '"><h2>' + c.name + '</h2>' +
        '<button type="button" class="round go" data-open="' + c.key + '" aria-label="' + c.open + '">' + icon('open') + '</button>' +
        '<p class="val"><span></span><small>' + c.unit + '</small><em class="badge" hidden></em></p>' +
        '<div class="wipe' + (c.key === 'rain' ? ' up' : '') + '"><svg class="mini" viewBox="0 0 240 ' + MINI + '" role="img"></svg></div><p class="notes"><span></span><span></span></p></article>');
    }
    // Lebar tiap bagian skala cahaya mengikuti batas di config.js.
    const a = C.luxPos(LUX.dark), b = C.luxPos(LUX.bright);
    $('luxBox').style.setProperty('--zones', [a, b - a, 100 - b].map((x) => x.toFixed(1) + 'fr').join(' '));
    drawScale();
    markChoice();
  }

  /** Tandai rentang dan parameter yang sedang dipilih. */
  function markChoice() {
    [...$('ranges').children].forEach((b, i) => {
      b.setAttribute('aria-pressed', String(b.dataset.range === state.range));
      if (b.dataset.range === state.range) $('ranges').style.setProperty('--i', i);
    });
    for (const b of $('tiles').children) b.setAttribute('aria-pressed', String(b.dataset.param === state.param));
    for (const e of document.querySelectorAll('.rangeName')) e.textContent = RANGE_TEXT[state.range];
    $('csvBtn').title = 'Unduh CSV (' + RANGE_TEXT[state.range].toLowerCase() + ')';
  }

  function renderAll() {
    const d = state.data;
    state.stale = isStale(d);
    $('app').classList.toggle('is-empty', !(d && d.buckets.length) && state.status !== 'loading');
    renderStateMsg();
    renderReset();
    renderNow();
    renderDevices();
    renderCharts();
    renderTable(d);
    tick();
    if (state.status !== 'loading') openPage();
  }
  function renderCharts() { renderHistory(state.data); renderPackets(state.data); }

  function isStale(d) { return !!(d && d.lastRcv && Date.now() - d.lastRcv > C.STALE_MS); }

  /** Bagian yang bergantung pada waktu sekarang, bukan hanya pada data. */
  function renderNow() {
    const d = state.data;
    $('app').classList.toggle('is-old', state.stale);
    renderReadout(d);
    renderHero(d);
    renderEvents(d);
  }

  /* ---------- Pesan keadaan ---------- */

  function renderStateMsg() {
    const el = $('stateMsg');
    const d = state.data;
    let title = '', body = '', retry = true;
    if (srcError) { title = 'Gagal terhubung'; body = srcError.message; retry = false; }
    else if (state.status === 'error') { title = 'Gagal terhubung ke Supabase'; body = state.error.message + ' Dicoba ulang tiap 30 detik.'; }
    else if (state.error && d) { title = 'Gagal memperbarui data'; body = state.error.message + ' Data terakhir dimuat ' + C.hhmm(d.now) + '.'; }
    el.hidden = !title;
    setHtml(el, title ? '<strong>' + esc(title) + '</strong>' + esc(body) +
      (retry ? '<button type="button" class="linkish" data-act="retry">Coba lagi</button>' : '') +
      (DEMO || d ? '' : '<a href="?demo=1">Lihat data simulasi</a>') : '');
  }

  /* ---------- Reset tampilan: data lama disembunyikan di browser ini, tidak dihapus ---------- */

  function renderReset() {
    const b = $('resetBtn');
    b.hidden = !state.reset && !(state.data && state.data.latest);
    b.textContent = state.reset ? 'Tampilkan semua' : 'Reset';
    b.title = state.reset ? 'Direset ' + C.dateTime(state.reset.at) + ' WIB' : 'Mulai tampilan dari nol. Data tidak dihapus.';
    $('resetNote').hidden = !state.reset;
    if (state.reset) setHtml($('resetNote'), 'Direset ' + C.when(state.reset.at, Date.now()) + '. Data lama tetap tersimpan.<button type="button" class="linkish">Tampilkan semua</button>');
  }
  function toggleReset() {
    const L = state.data && state.data.latest;
    if (!state.reset && !L) return;
    // Batasnya paket terakhir, bukan jam browser, supaya tidak terpengaruh selisih jam TX.
    state.reset = state.reset ? null : { t: L.t + 1, at: Date.now() };
    try {
      if (state.reset) localStorage.setItem(RESET_KEY, JSON.stringify(state.reset)); else localStorage.removeItem(RESET_KEY);
    } catch (e) { /* abaikan */ }
    state.tablePage = 0;
    animateCharts('hist', 'packets');
    refresh();
  }

  /* ---------- Data terbaru: susunannya mengikuti halaman lokal di TX ---------- */

  const DASH = '-';
  const val = (v, d, unit) => (C.isNum(v) ? C.fmt(v, d) + ' ' + unit : DASH);
  const seconds = (ms) => (C.isNum(ms) ? Math.round(ms / 1000) + ' detik' : DASH);

  /** Hitung mundur paket berikutnya, diperkirakan dari jarak antarpaket. */
  function nextPacket(d) {
    const every = d && C.packetInterval(d.rows24);
    if (!every || isStale(d)) return DASH;
    const left = Math.ceil(Math.min(every, d.lastRcv + every - Date.now()) / 1000);
    return left > 0 ? left + ' detik' : 'Menunggu';
  }

  /** [[judul, gagal?, [[label, nilai, id?], ...]], ...] */
  function readoutGroups(d) {
    const L = (d && d.latest) || {}, has = !!(d && d.latest);
    const bad = (key) => has && C.sensorFailed(L, C.SENSORS.find((s) => s.key === key));
    const today = has ? rainToday(L, Date.now()) : null;
    const tip = Number(cfg.RAIN_MM_PER_TIP);
    const pk = d && d.rows24.length ? C.analyzePackets(d.rows24) : null;
    return [
      ['', false, [
        ['Tanggal', has ? C.dayMonth(L.t) + ' ' + new Date(L.t + 7 * HOUR).getUTCFullYear() : DASH],
        ['Waktu', has ? C.hhmmss(L.t) + ' WIB' : DASH],
      ]],
      ['DHT22', bad('DHT22'), [['Suhu', val(L.temp_dht, 2, '\u00b0C')], ['Kelembapan', val(L.hum_dht, 2, '%')]]],
      ['BMP280', bad('BMP280'), [['Suhu', val(L.temp_bme, 2, '\u00b0C')], ['Tekanan udara', val(L.pressure_hpa, 2, 'hPa')]]],
      ['BH1750', bad('BH1750'), [['Cahaya', val(L.lux, 2, 'lux')]]],
      ['RAIN GAUGE', false, [
        ...(tip > 0 ? [['Jumlah tip', C.isNum(today) ? Math.round(today / tip) + ' tip' : DASH], ['Kalibrasi', C.fmt(tip, 3) + ' mm/tip']] : []),
        ['Hujan 60 menit', val(L.rain_rate_mmh, 3, 'mm/jam')], ['Hujan hari ini', val(today, 3, 'mm')],
      ]],
      ['DATA TAMBAHAN', false, [
        ['Dew point', val(C.pickDew(has ? L : null), 2, '\u00b0C')], ['Heat index', val(C.pickHeat(has ? L : null), 2, '\u00b0C')],
        ['Selisih suhu', C.isNum(L.temp_dht) && C.isNum(L.temp_bme) ? C.fmtDelta(L.temp_dht - L.temp_bme, 2) + ' \u00b0C' : DASH],
      ]],
      ['LORA', false, [
        ['Status', !has ? DASH : state.stale ? 'Tidak ada paket' : 'Diterima RX'],
        ['Nomor paket', C.isNum(L.seq) ? String(L.seq) : DASH],
        ['Interval', seconds(d && C.packetInterval(d.rows24))],
        ['Paket berikut', nextPacket(d), 'nextPkt'],
        ['RSSI', val(L.rssi, 0, 'dBm')], ['SNR', val(L.snr, 2, 'dB')],
        ['Hilang 24 jam', pk ? pk.lost.toLocaleString('id-ID') + ' dari ' + (pk.received + pk.lost).toLocaleString('id-ID') : DASH],
      ]],
    ];
  }

  function renderReadout(d) {
    const host = $('readout'), L = d && d.latest;
    const old = [...host.querySelectorAll('dd')].map((e) => e.textContent);
    const key = L ? L.t + ':' + L.seq : null;
    const fresh = key && host.dataset.key && host.dataset.key !== key; // sorot perubahan hanya saat paket baru
    let n = 0;
    setHtml(host, readoutGroups(d).map(([title, bad, rows]) => '<div class="ro">' +
      (title ? '<h3>[' + title + ']' + (bad ? ' <span>GAGAL</span>' : '') + '</h3>' : '') + '<dl>' +
      rows.map(([k, v, id]) => {
        const changed = fresh && !id && old[n] !== v;
        n++;
        return '<div><dt>' + k + '</dt><dd' + (id ? ' id="' + id + '"' : '') + (changed ? ' class="chg"' : '') + '>' + esc(v) + '</dd></div>';
      }).join('') + '</dl></div>').join(''));
    if (key) host.dataset.key = key;
    $('copyBtn').disabled = !L;
  }

  /** Salin sebagai teks polos dengan titik dua sejajar. */
  async function copyReadout() {
    const text = [cfg.STATION_NAME + ' ' + cfg.NODE_ID + (DEMO ? ' (SIMULASI)' : '')].concat(readoutGroups(state.data).flatMap(([title, bad, rows]) =>
      (title ? ['[' + title + ']' + (bad ? ' GAGAL' : '')] : []).concat(rows.filter((r) => !r[2]).map(([k, v]) => k.padEnd(15) + ': ' + v)))).join('\n');
    const b = $('copyBtn');
    try { await navigator.clipboard.writeText(text); b.textContent = 'Tersalin'; } catch (e) { b.textContent = 'Gagal menyalin'; }
    setTimeout(() => { b.textContent = 'Salin'; }, 2000);
  }

  /* ---------- Parameter di bagian Riwayat ---------- */

  // span/tick/cap: lihat WSCalc.axisRange. Hujan digambar sebagai batang, lainnya garis.
  const PARAMS = [
    { key: 'temp', name: 'Suhu', unit: '\u00b0C', d: 1, pick: (r) => C.pickTemp(r).v, f: 'temp_bme', src: 'BMP280', f2: 'temp_dht', src2: 'DHT22', span: 4, tick: 1 },
    { key: 'hum', name: 'Kelembapan', unit: '%', d: 0, f: 'hum_dht', src: 'DHT22', span: 10, tick: 5, cap: 100 },
    { key: 'pres', name: 'Tekanan', unit: 'hPa', d: 1, f: 'pressure_hpa', src: 'BMP280', span: 4, tick: 2 },
    { key: 'rain', name: 'Hujan', unit: 'mm', d: 1, src: 'Penakar hujan' },
    { key: 'lux', name: 'Cahaya', unit: 'lux', d: 0, f: 'lux', src: 'BH1750' },
    { key: 'rssi', name: 'Sinyal LoRa', unit: 'dBm', d: 0, f: 'rssi', src: 'RSSI di RX', span: 10, tick: 5 },
  ];
  for (const p of PARAMS) if (!p.pick) p.pick = (r) => r[p.f];

  const setText = (id, t) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
  /** Tulis isi elemen hanya bila berubah, supaya browser tidak menata ulang bagian yang sama. */
  const setHtml = (e, html) => { if (e.drawn !== html) { e.drawn = html; e.innerHTML = html; } };
  /** "24,1\u201333,8"; angka negatif memakai "s.d." supaya tandanya tidak bertumpuk. */
  const between = (mm, d) => C.fmt(mm.lo, d) + (mm.lo < 0 ? ' s.d. ' : '\u2013') + C.fmt(mm.hi, d);
  const temp = (r) => C.pickTemp(r).v;

  /* ---------- Gerakan ---------- */

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const calm = () => motion.matches;
  const INTRO_MS = 1500;

  const rolls = {};
  /** Gerakkan angka dari nilai yang sedang tampil ke nilai baru; show(v) menulisnya. first = {from, delay, ms} untuk tampilan pertama. */
  function roll(key, to, show, first) {
    const r = rolls[key] || (rolls[key] = { v: null, to: undefined, id: 0 });
    if (!C.isNum(to)) to = null;
    if (r.to === to) return;
    r.to = to;
    cancelAnimationFrame(r.id);
    const o = r.v === null && first ? first : { from: r.v, delay: 0, ms: 800 }, from = o.from;
    const put = (v) => { r.v = v; show(v); };
    if (to === null || !C.isNum(from) || calm() || document.hidden) { put(to); return; }
    put(from);
    let t0 = 0;
    const step = (t) => {
      const p = Math.max(0, Math.min(1, (t - t0) / o.ms));
      put(p < 1 ? from + (to - from) * (1 - (1 - p) ** 3) : to);
      if (p < 1) r.id = requestAnimationFrame(step);
    };
    // Dihitung sejak frame kedua: frame pertama dipakai browser untuk menata isi yang baru. Sebelum halaman tampil, angkanya menunggu.
    const start = (t) => { if (opened) { t0 = t + o.delay; step(t); } else r.id = requestAnimationFrame(start); };
    r.id = requestAnimationFrame(() => { r.id = requestAnimationFrame(start); });
  }

  /** Pasang kelas sebentar, cukup untuk satu animasi CSS. */
  function flash(el, cls, ms) {
    if (el.classList.contains(cls)) { el.classList.remove(cls); void el.getBoundingClientRect(); } // mulai lagi dari awal
    el.classList.add(cls);
    clearTimeout(el[cls]); el[cls] = setTimeout(() => el.classList.remove(cls), ms);
  }

  let opening = false, opened = false;
  /** Tampilkan bagian utama untuk pertama kali. Dipanggil saat data tiba, atau setelah 1,5 detik bila datanya lama. */
  function openPage() {
    if (opening) return;
    if (document.hidden) { document.addEventListener('visibilitychange', openPage, { once: true }); return; }
    opening = true;
    const show = () => {
      opened = true;
      $('app').classList.remove('is-wait');
      intro('is-intro');
      if (state.drawn) intro('is-draw');
    };
    if (calm()) { show(); return; }
    // Isinya digambar dulu selagi belum terlihat. Geraknya mulai setelah 50 ms tanpa jeda, paling lama 0,4 detik.
    let first = 0, last = 0, pause = 0;
    const settle = (t) => {
      first = first || t;
      if (t - last > 30) pause = t;
      last = t;
      if (t - pause > 48 || t - first > 400) show(); else requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  }
  /** Animasi pembuka: is-intro saat halaman tampil, is-draw saat data pertama tiba. */
  function intro(cls) {
    if (calm()) return;
    introEnd = performance.now() + INTRO_MS;
    flash($('app'), cls, INTRO_MS);
  }

  let fading = null;
  /** Ganti tampilan dengan pudar 1 detik. Browser menumpuk gambar lama dan baru, jadi yang bergerak hanya opacity. */
  function fade(paint) {
    if (!document.startViewTransition || calm() || document.hidden || $('app').classList.contains('is-wait') || $('ringkasan').getBoundingClientRect().bottom <= 0) { paint(); return; }
    const v = fading = document.startViewTransition(paint), done = () => { if (fading === v) fading = null; };
    v.updateCallbackDone.catch(console.error);
    v.ready.catch(() => {}); // pudarnya dilewati, tampilan barunya tetap terpasang
    v.finished.then(done, done);
  }
  /** Selama memudar, browser tidak meneruskan klik ke tombol. Menekan layar menuntaskan pudarnya, lalu kliknya diteruskan. */
  function passClicks() {
    document.addEventListener('pointerdown', () => { if (fading) fading.skipTransition(); }, true);
    document.addEventListener('click', (e) => {
      if (e.target !== document.documentElement) return;
      const el = document.elementFromPoint(e.clientX, e.clientY), b = el && el.closest('a, button');
      if (b) { e.stopImmediatePropagation(); b.click(); }
    }, true);
  }

  /* ---------- Bagian utama: kondisi cuaca, cahaya, alat ukur suhu, dan empat kartu ---------- */

  const rainToday = (L, now) => (L && C.dayKey(L.t) === C.dayKey(now) ? L.rain_today_mm : null); // hanya berlaku untuk hari (WIB) paket terakhir
  /** "14.10", "kemarin 22.05", atau "26 Des 18.12" untuk dipakai di dalam kalimat. */
  function clock(t, now) {
    const days = C.dayKey(now) - C.dayKey(t);
    return (days < 1 ? '' : days === 1 ? 'kemarin ' : C.dayMonth(t) + ' ') + C.hhmm(t);
  }

  function renderHero(d) {
    const L = d && d.latest, light = C.lightNow(d ? d.rows24 : [], LUX);
    const forced = src && src.sim ? src.sim.day : undefined; // ?suasana= pada simulasi
    const wx = C.condition(L, { stale: state.stale, light: light.status, day: forced === undefined ? !!L && C.isDay(L.t) : forced });
    const icon = state.status === 'loading' ? 'load' : wx, changed = icon !== state.icon;
    state.wx = wx;
    state.icon = icon;
    if (changed) fade(() => paintHero(d, light)); else paintHero(d, light);
  }

  function paintHero(d, light) {
    const now = Date.now(), L = d && d.latest, rows = d ? d.rows24 : [], app = $('app'), { wx, icon } = state;
    const today = rows.filter((r) => r.t >= C.dayStart(now));
    if ($('wxIcon').dataset.icon !== icon) {
      $('wxIcon').dataset.icon = icon;
      $('wxIcon').innerHTML = window.WSSky.ICON[icon];
      app.dataset.wx = wx;
      paintBar();
    }
    sky.set(wx, L ? L.rain_rate_mmh : 0);
    setText('wxName', state.status === 'loading' ? 'Memuat data' : C.CONDITION[wx]);
    setText('wxText', wxSentence(d, light));
    renderLight(L, light);

    const v = L ? temp(L) : null, range = C.minMax(today, temp), diff = state.stale ? null : C.hourChange(rows, L, temp);
    if (C.isNum(v) && !state.drawn) { state.drawn = true; if (opened) intro('is-draw'); }
    $('tempUnit').hidden = !C.isNum(v);
    setText('tempDiff', C.isNum(diff) ? C.fmtDelta(diff, 1) + ' \u00b0C dari 1 jam lalu' : '');
    setText('tempToday', range ? 'Hari ini ' + between(range, 1) + ' \u00b0C' : '');
    drawGauge(v, range);
    // Pertama kali jarum dan angka mulai dari ujung skala; setelah itu dari nilai yang sedang tampil.
    roll('temp', v, (x) => { setText('tempNow', C.fmt(x, 1)); turnNeedle(x); }, { from: Math.min(SCALE.lo, v), delay: 250, ms: 1000 });
    setHtml($('feels'), [['Terasa', C.pickHeat(L)], ['Titik embun', C.pickDew(L)]].map(([k, x]) => '<div><dt>' + k + '</dt><dd>' + val(x, 1, '\u00b0C') + '</dd></div>').join(''));

    for (const c of CARDS) {
      const el = $('card-' + c.key), x = c.read(L, rows, today, now), badge = L && !state.stale ? x.badge : '';
      const num = el.querySelector('.val span'), mini = el.querySelector('.mini'), graph = L ? x.graph : '';
      roll(c.key, x.value, (y) => { num.textContent = C.fmt(y, c.d); });
      el.querySelector('.badge').textContent = badge || '';
      el.querySelector('.badge').hidden = !badge;
      setHtml(mini, graph);
      mini.setAttribute('aria-label', x.about);
      el.querySelectorAll('.notes span').forEach((e, i) => { e.textContent = L ? x.notes[i] : ''; });
    }
    markPacket(rows, L);
  }

  /** Satu kalimat dari data untuk kondisi sekarang. \u00a0 menjaga jam tetap sebaris dengan kata sebelumnya. */
  function wxSentence(d, light) {
    const now = Date.now(), L = d && d.latest;
    if (state.wx === 'none') {
      if (state.status === 'loading') return '';
      if (!d) return 'Server tidak dapat dihubungi';
      if (!d.lastRcv) return 'Belum ada paket dari stasiun';
      return state.stale ? 'Paket terakhir diterima ' + clock(d.lastRcv, now) + ', ' + C.ago(now - d.lastRcv) : 'Menunggu paket baru';
    }
    if (L.rain_rate_mmh > 0) {
      const from = C.rainSince(d.rows24);
      return 'Intensitas ' + C.fmt(L.rain_rate_mmh, 1) + ' mm/jam' + (from ? ', hujan sejak\u00a0' + clock(from, now) : '');
    }
    const since = light.since ? ' sejak\u00a0' + clock(light.since, now) : '';
    if (!light.status) return 'Nilai cahaya kosong' + (since || ' di paket terakhir');
    const last = C.lastRain(d.rows24);
    return 'Cahaya ' + C.LIGHT[light.status].toLowerCase() + since + (last ? ', hujan terakhir\u00a0' + clock(last, now) : rainToday(L, now) === 0 ? ', belum hujan hari ini' : '');
  }

  /** Status BH1750, nilai lux, dan penanda pada skala logaritmik. */
  function renderLight(L, light) {
    const lux = L && C.isNum(L.lux) ? L.lux : null, status = lux === null ? null : light.status;
    setText('luxStatus', status ? C.LIGHT[status] : L ? 'BH1750 tidak terbaca' : 'Belum ada data');
    $('luxRead').hidden = lux === null;
    $('luxPin').hidden = lux === null;
    // Di bawah 10 lux ditulis dua desimal, supaya 9,99 tidak tampil sebagai 10.
    roll('lux', lux, (v) => setText('luxNow', v < 10 ? C.fmt(v, 2) : C.fmt(Math.floor(v), 0)));
    if (lux !== null) $('luxPin').style.transform = 'translateX(' + C.luxPos(lux).toFixed(1) + '%)';
    for (const e of $('luxBox').querySelectorAll('[data-light]')) e.classList.toggle('on', e.dataset.light === status);
  }

  /* Alat ukur suhu: 15\u201345 \u00b0C, satu garis tiap 0,25 \u00b0C */

  const SCALE = { lo: 15, hi: 45 }, LINES = 120;
  const turn = (pct) => 150 + 2.4 * pct; // busur 240 derajat, dari kiri bawah searah jarum jam
  const at = (r, pct) => { const a = (turn(pct) * Math.PI) / 180; return [(r * Math.cos(a)).toFixed(1), (r * Math.sin(a)).toFixed(1)]; };

  function drawScale() {
    let s = '<g>';
    // Dikelompokkan per sepuluh garis: saat halaman dibuka yang bergerak 13 kelompok, bukan 121 garis.
    for (let i = 0; i <= LINES; i++) {
      if (i % 10 === 0) s += (i ? '</g>' : '') + '<g class="seg" style="--i:' + i / 10 + '">';
      const [x1, y1] = at(173, (i / LINES) * 100), [x2, y2] = at(200, (i / LINES) * 100);
      s += '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '"/>';
    }
    s += '</g></g>';
    for (let v = SCALE.lo; v <= SCALE.hi; v += 5) {
      const [x, y] = at(153, C.gaugePct(v, SCALE));
      s += '<text x="' + x + '" y="' + y + '" dy=".36em">' + v + '</text>';
    }
    $('gauge').innerHTML = s + '<g class="needle"><path d="M138 0H205"/><circle cx="205" r="5.5"/></g>';
  }

  function turnNeedle(v) {
    const hand = $('gauge').querySelector('.needle');
    hand.style.display = C.isNum(v) ? '' : 'none';
    if (C.isNum(v)) hand.style.transform = 'rotate(' + turn(C.gaugePct(v, SCALE)).toFixed(1) + 'deg)';
  }

  /** v = suhu sekarang, range = {lo, hi} hari ini (garis oranye). Keduanya boleh kosong. */
  function drawGauge(v, range) {
    const svg = $('gauge'), pos = (x) => Math.round((C.gaugePct(x, SCALE) / 100) * LINES);
    const cur = C.isNum(v) ? pos(v) : -1, a = range ? pos(range.lo) : 1, b = range ? pos(range.hi) : 0;
    svg.querySelectorAll('line').forEach((e, i) => {
      const hot = i >= a && i <= b;
      e.classList.toggle('hot', hot);
      e.style.opacity = hot ? 1 : i <= cur ? (0.3 + (0.6 * i) / cur).toFixed(2) : 0.24;
    });
    // Angka skala yang tertimpa jarum disembunyikan.
    svg.querySelectorAll('text').forEach((e, i) => { e.style.opacity = cur >= 0 && Math.abs(cur - i * (LINES / 6)) < 5 ? 0 : 1; });
  }

  /* Empat kartu. read() mengembalikan angka besar, lencana, grafik mini, dan dua keterangan. */

  const MINI = 58; // tinggi grafik mini; lebarnya 240
  const LAST = 60;  // paket pada grafik mini LoRa
  const tipZone = (x, w, text) => '<rect class="hit" x="' + x + '" y="0" width="' + w + '" height="' + MINI + '" data-tip="' + text + '"/>';
  const lastHour = (map) => Math.max(...[...map].filter(([, v]) => C.isNum(v)).map(([t]) => t));
  const endDot = (x, y) => '<circle class="m-halo" cx="' + x + '" cy="' + y + '" r="8"/><circle class="m-fill" cx="' + x + '" cy="' + y + '" r="3.6"/>';

  /** Satu batang per jam hari ini. Jam yang belum lewat dan jam tanpa data hanya garis samar. */
  function rainGraph(today, now) {
    const day = C.dayStart(now), points = today.map((r) => ({ t: r.t, rain: r.rain_today_mm })).filter((p) => C.isNum(p.rain));
    // Setelah tip direset di TX, batangnya mulai dari reset itu, supaya jumlahnya sama dengan angka di kartu.
    let zero = 0;
    points.forEach((p, i) => { if (i && p.rain < points[i - 1].rain) zero = i; });
    const from = !zero && state.reset ? Math.max(day, state.reset.t) : day;
    const mm = new Map(C.hourlyRain(points.slice(zero), from, now + 10 * MIN).map((s) => [s.t, s.mm]));
    const top = Math.max(2, ...[...mm.values()].filter(C.isNum)), last = lastHour(mm);
    let s = '';
    for (let i = 0; i < 24; i++) {
      const t = day + i * HOUR, v = mm.get(t), has = C.isNum(v), h = has ? Math.max(4, (v / top) * (MINI - 12)) : 4, x = i * 10 + 3.5;
      s += '<rect class="' + (has ? 'm-fill' : 'm-faint') + '" x="' + x + '" y="' + (MINI - h).toFixed(1) + '" width="3" height="' + h.toFixed(1) + '" rx="1.5"/>';
      if (t === last) s += endDot(x + 1.5, (MINI - h).toFixed(1));
      s += tipZone(i * 10, 10, C.hhmm(t) + '\u2013' + C.hhmm(t + HOUR) + (has ? ': ' + C.fmt(v, 1) + ' mm' : t > now ? '' : ': tidak ada data'));
    }
    return s;
  }

  /** Garis rata-rata 20 menit selama 24 jam. Garis terputus bila datanya kosong. */
  function lineGraph(rows, f, now, unit) {
    const step = 20 * MIN, from = now - DAY, list = C.summarize(rows, from, now + 10 * MIN, step / 1000).filter((b) => C.isNum(b[f]));
    if (!list.length) return '';
    const mm = C.minMax(list, (b) => b[f]), span = Math.max(10, mm.hi - mm.lo), low = (mm.hi + mm.lo - span) / 2;
    const x = (t) => Math.max(0, Math.min(1, (t + step / 2 - from) / DAY)) * 230, y = (v) => MINI - 8 - ((v - low) / span) * (MINI - 18);
    let path = '', zones = '';
    list.forEach((b, i) => {
      const p = x(b.t).toFixed(1) + ' ' + y(b[f]).toFixed(1), joined = i && b.t - list[i - 1].t === step;
      path += (joined ? 'L' : 'M') + p + (joined ? '' : 'h.01'); // titik tunggal tetap terlihat
      zones += tipZone((x(b.t) - 1.6).toFixed(1), 3.2, C.hhmm(b.t) + ': ' + C.fmt(b[f], 0) + ' ' + unit);
    });
    const e = list[list.length - 1];
    return '<path class="m-line" d="' + path + '"/>' + endDot(x(e.t).toFixed(1), y(e[f]).toFixed(1)) + zones;
  }

  /** Satu garis per paket, terbaru di kanan: pendek samar diterima, panjang oranye hilang. extra = garis lama yang bergeser keluar. */
  function packetGraph(rows, extra) {
    const list = C.lastPackets(rows, LAST + extra), w = 240 / LAST;
    const bars = list.map((got, i) => {
      const x = ((LAST - list.length + i) * w + 0.6).toFixed(1);
      return got ? '<rect class="m-got" x="' + x + '" y="26" width="2" height="18" rx="1"/>' : '<rect class="m-lost" x="' + x + '" y="12" width="2.6" height="32" rx="1.3"/>';
    }).join('');
    return '<svg width="240" height="' + MINI + '"><g class="strip" style="--n:' + extra + '">' + bars + '</g></svg><circle class="ping" cx="237.6" cy="35" r="12"/>';
  }

  /** Paket baru: garisnya masuk dari kanan dan kartu LoRa berdenyut sekali. */
  function markPacket(rows, L) {
    const key = L ? L.t : null, old = state.seenPacket, svg = $('card-lora').querySelector('.mini');
    state.seenPacket = key;
    if (!key || !old || key <= old || calm() || document.hidden) return;
    const at = rows.findIndex((r) => r.t >= old);
    const extra = Math.min(LAST, C.lastPackets(rows.slice(Math.max(0, at)), LAST + 1).length - 1); // termasuk yang hilang di antaranya
    if (extra < 1) return;
    svg.innerHTML = packetGraph(rows, extra) + svg.querySelector('.hit').outerHTML;
    svg.drawn = null;
    flash(svg, 'is-new', 1250);
  }

  /** Satu titik per jam selama 24 jam. */
  function dotGraph(rows, f, now, unit) {
    const end = C.hourStart(now), from = end - 23 * HOUR;
    const by = new Map(C.summarize(rows, from, end + HOUR, 3600).map((b) => [b.t, b[f]]));
    const mm = C.minMax([...by.values()], (v) => v);
    if (!mm) return '';
    const span = Math.max(4, mm.hi - mm.lo), low = (mm.hi + mm.lo - span) / 2; // paling sempit 4 hPa, supaya perubahan kecil tidak tampak besar
    const last = lastHour(by);
    let s = '';
    for (let i = 0; i < 24; i++) {
      const t = from + i * HOUR, v = by.get(t), has = C.isNum(v), x = i * 10 + 5, y = has ? (MINI - 12 - ((v - low) / span) * (MINI - 22)).toFixed(1) : MINI - 2;
      if (!has && t === end) break; // jam yang baru mulai
      s += t === last ? endDot(x, y) : '<circle class="' + (has ? 'm-fill' : 'm-faint') + '" cx="' + x + '" cy="' + y + '" r="' + (has ? 2.8 : 1.6) + '"/>';
      s += tipZone(i * 10, 10, C.hhmm(t) + '\u2013' + C.hhmm(t + HOUR) + ': ' + (has ? C.fmt(v, 1) + ' ' + unit : 'tidak ada data'));
    }
    return s;
  }

  const CARDS = [
    { key: 'rain', host: 'cardsA', name: 'Hujan hari ini', unit: 'mm', d: 1, open: 'Buka riwayat hujan', read(L, rows, today, now) {
      const mm = rainToday(L, now), rate = L ? L.rain_rate_mmh : null, last = C.lastRain(rows);
      return { value: mm, badge: rate > C.HEAVY_RAIN_MMH ? 'Lebat' : L && !C.isNum(L.rain_today_mm) ? 'Gagal' : '',
        graph: rainGraph(today, now), about: 'Hujan per jam hari ini',
        notes: [val(rate, 1, 'mm/jam'), last ? 'Terakhir ' + C.when(last, now) : mm === 0 ? 'Belum hujan' : ''] };
    } },
    { key: 'hum', host: 'cardsA', name: 'Kelembapan', unit: '%', d: 0, open: 'Buka riwayat kelembapan', read(L, rows, today, now) {
      const pick = (r) => r.hum_dht, mm = C.minMax(today, pick), diff = state.stale ? null : C.hourChange(rows, L, pick);
      return { value: L && L.hum_dht, badge: L && !C.isNum(L.hum_dht) ? 'Gagal' : '',
        graph: lineGraph(rows, 'hum_dht', now, '%'), about: 'Kelembapan DHT22 selama 24 jam',
        notes: [mm ? 'Hari ini ' + between(mm, 0) + '%' : '', C.isNum(diff) ? C.fmtDelta(diff, 0) + '% dalam 1 jam' : ''] };
    } },
    { key: 'lora', host: 'cardsB', name: 'Kualitas LoRa', unit: '% hilang', d: 1, open: 'Buka jaringan', read(L, rows) {
      const loss = C.analyzePackets(rows).lossPct, list = C.lastPackets(rows, LAST), lost = list.filter((x) => !x).length;
      return { value: loss, badge: loss > C.LOSS_LIMIT_PCT ? 'Tinggi' : '',
        graph: packetGraph(rows, 0) + tipZone(0, 240, list.length + ' paket terakhir, ' + lost + ' hilang'), about: list.length + ' paket terakhir, ' + lost + ' hilang',
        notes: ['RSSI ' + val(L && L.rssi, 0, 'dBm'), 'SNR ' + val(L && L.snr, 1, 'dB')] };
    } },
    { key: 'pres', host: 'cardsB', name: 'Tekanan', unit: 'hPa', d: 1, open: 'Buka riwayat tekanan', read(L, rows, today, now) {
      const diff = state.stale ? null : C.hourChange(rows, L, (r) => r.pressure_hpa, 3 * HOUR);
      return { value: L && L.pressure_hpa, badge: L && !C.isNum(L.pressure_hpa) ? 'Gagal' : '',
        graph: dotGraph(rows, 'pressure_hpa', now, 'hPa'), about: 'Tekanan per jam selama 24 jam',
        notes: C.isNum(diff) ? [C.trendWord(diff, C.STEADY_HPA) + ' ' + C.fmt(Math.abs(diff), 1) + ' hPa', 'dalam 3 jam'] : ['', ''] };
    } },
  ];

  /* ---------- Peringatan, kejadian, dan komponen ---------- */

  const EVENT_ICON = { stale: 'alert', rain: 'rain', loss: 'radio', restart: 'sync', sensor: 'chip', start: 'radio', late: 'upload', reconnect: 'wifi', resume: 'wifi' };
  const PART_ICON = { BMP280: 'temp', DHT22: 'drop', BH1750: 'sun', RAIN: 'rain', RTC: 'clock', LORA: 'radio', WIFI: 'wifi', QUEUE: 'upload', SD: 'card', DB: 'db', PUSH: 'sync' };
  const feedItem = (ic, title, detail, cls, status) => '<li class="' + (cls || '') + '"><i>' + icon(ic) + '</i><b>' + title + '</b>' + (status || '') + '<span>' + detail + '</span></li>';

  function renderEvents(d) {
    const now = Date.now(), L = d && d.latest;
    const none = (t) => '<li class="none">' + t + '</li>';
    const alerts = L ? C.alerts({ rows: d.rows24, latest: L, lastRcv: d.lastRcv, now }) : [];
    setHtml($('alertList'), alerts.length ? alerts.map((x) => feedItem(EVENT_ICON[x.kind], esc(x.title), esc(x.detail), 'bad')).join('') : none(L ? 'Tidak ada peringatan' : emptyText()));
    $('bellCount').hidden = !alerts.length;
    setText('bellCount', String(alerts.length));
    $('bellBtn').setAttribute('aria-label', 'Peringatan' + (alerts.length ? ', ' + alerts.length : ''));
    const acts = L ? C.activities(d.rows24, now) : [], shown = acts.slice(0, 5);
    setHtml($('activityList'), shown.map((x) => feedItem(EVENT_ICON[x.kind], esc(x.title), '<time>' + (now - x.t < DAY ? C.hhmm(x.t) : C.dayMonth(x.t)) + '</time>' + esc(x.detail))).join('') +
      (acts.length > shown.length ? none((acts.length - shown.length) + ' kejadian lain') : acts.length ? '' : none(L ? 'Tidak ada kejadian' : emptyText())));
  }

  function renderDevices() {
    const d = state.data;
    const err = srcError || state.error;
    const s = C.deviceStatus({ rows: d ? d.rows24 : [], latest: d && d.latest, lastRcv: d && d.lastRcv, now: Date.now(), conn: err && !d ? null : state.conn, error: err });
    for (const [id, u] of [['tx', s.tx], ['rx', s.rx], ['sv', s.server]]) {
      for (const e of document.querySelectorAll('[data-unit=' + id + ']')) { e.className = 'st ' + u.state; e.textContent = u.label; }
      setHtml($(id + 'Parts'), u.parts.map((p) => feedItem(PART_ICON[p.key], p.name, esc(p.detail), '', '<em class="st ' + p.state + '">' + esc(p.label) + '</em>')).join(''));
    }
  }

  /* ---------- Warna untuk grafik ---------- */

  /** Warna diambil dari bagian halaman tempat grafik berada: Riwayat gelap, Jaringan terang. */
  function theme(id) {
    const cs = getComputedStyle($(id)), v = (n) => cs.getPropertyValue(n).trim();
    return { ink: v('--ink'), muted: v('--muted'), line: v('--line'), tip: v('--tip'), tipEdge: v('--tip-edge'), area: v('--area'), second: v('--second'), direct: v('--direct'), late: v('--late'), lost: v('--lost') };
  }

  const FONT = 'Inter, "Segoe UI", Roboto, Arial, sans-serif';
  const charts = {};
  const seen = {};                              // grafik baru digambar setelah terlihat di layar
  const fresh = { hist: true, packets: true };  // grafik bergerak saat pertama tampil atau saat pilihannya diganti
  const animateCharts = (...ids) => ids.forEach((id) => { fresh[id] = true; });
  let resizeTimer = null, fontReady = false;
  function chart(id) {
    if (!window.echarts) return null;
    if (!charts[id]) {
      const c = charts[id] = window.echarts.init($(id), null, { renderer: 'canvas' });
      // Posisi kursor disimpan supaya tooltip tetap tampil saat grafik digambar ulang oleh paket baru.
      c.on('showTip', (e) => { c.tipAt = { x: e.x, y: e.y }; });
      c.on('hideTip', () => { c.tipAt = null; });
      let w = $(id).clientWidth, h = $(id).clientHeight;
      new ResizeObserver(() => {
        const wide = $(id).clientWidth, high = $(id).clientHeight;
        if (wide === w && high === h) return; // panggilan pertama: resize() akan menghentikan animasi pembuka
        c.resize();
        h = high;
        if (wide === w) return;
        w = wide; // jumlah label jam mengikuti lebar
        clearTimeout(resizeTimer); resizeTimer = setTimeout(renderCharts, 150);
      }).observe($(id));
    }
    return charts[id];
  }
  function chartMsg(id, text) {
    const host = $(id);
    let m = host.querySelector('.chart-msg');
    if (!text) { if (m) m.remove(); return; }
    if (!m) { m = document.createElement('div'); m.className = 'chart-msg'; host.appendChild(m); }
    m.textContent = text;
  }
  function noChartLib(id) {
    if (window.echarts) return false;
    chartMsg(id, 'Grafik gagal dimuat. Periksa koneksi internet.');
    return true;
  }
  function emptyText() {
    if (state.status === 'error') return 'Data tidak tersedia';
    if (state.status === 'loading') return 'Memuat data';
    return 'Belum ada data';
  }

  /* ---------- Grafik ---------- */

  // fontFamily ditulis di tiap axisLabel: ECharts tidak memakai textStyle global saat menghitung ruang label sumbu.
  /** Gambar option pada kotak id; option = fungsi(T) supaya tidak dihitung bila datanya kosong. */
  function draw(id, d, option) {
    if (noChartLib(id) || !fontReady || !seen[id]) return;
    const c = chart(id);
    if (!d || !d.buckets.length) { c.clear(); chartMsg(id, emptyText()); return; }
    chartMsg(id, null);
    const T = theme(id), tipAt = c.tipAt, o = option(T);
    o.tooltip = { confine: true, backgroundColor: T.tip, borderColor: T.tipEdge, borderRadius: 12, padding: [9, 14], transitionDuration: 0.12, extraCssText: GLASS, textStyle: { color: T.ink, fontSize: 12 }, ...o.tooltip };
    c.setOption({ animation: fresh[id] && !calm(), animationDuration: 900, animationEasing: 'cubicOut', textStyle: { fontFamily: FONT }, ...o }, true);
    fresh[id] = false;
    if (tipAt) c.dispatchAction({ type: 'showTip', ...tipAt });
  }
  const GLASS = '-webkit-backdrop-filter:blur(20px) saturate(140%);backdrop-filter:blur(20px) saturate(140%);box-shadow:0 14px 30px -18px rgba(0,0,0,.45)';
  const tipTable = (title, rows) => '<b>' + title + '</b><table class="tip">' + rows.map(([k, v]) => '<tr><td>' + k + '</td><td>' + v + '</td></tr>').join('') + '</table>';
  const withUnit = (v, p) => (C.isNum(v) ? C.fmt(v, p.d) + ' ' + p.unit : '-');

  const SPAN_TEXT = { 120: '2 menit', 300: '5 menit', 1800: '30 menit' };
  const barText = (d) => ({ [DAY]: '1 hari', [HOUR]: '1 jam', [10 * MIN]: '10 menit' }[d ? d.barStep : HOUR]);

  function renderHistory(d) {
    const p = PARAMS.find((x) => x.key === state.param), has = d && d.buckets.length, bars = p.key === 'rain';
    const slots = !has ? [] : C.hourlyRain(d.buckets.map((b) => ({ t: b.t, rain: b.rain_today_last })), d.w.from, d.w.to, d.barStep)
      .filter((s) => s.t >= C.slotStart(d.viewFrom, d.barStep));
    const total = slots.reduce((s, x) => s + (x.mm || 0), 0);
    // 7 hari hanya tersedia sebagai rata-rata per 30 menit; rentang lain dari setiap paket.
    const list = !has ? [] : d.range === '7d' ? d.buckets : d.rows24.filter((r) => r.t >= d.w.from);
    PARAMS.forEach((x, i) => {
      const mm = x.key === 'rain' ? null : C.minMax(list, x.pick);
      setHtml($('tiles').children[i].querySelector('span'), !has || (!mm && x.key !== 'rain') ? '-' : (mm ? between(mm, x.d) : C.fmt(total, 1)) + ' <small>' + x.unit + '</small>');
    });
    setHtml($('histKey'), '<span><i></i>' + p.src + '</span>' + (p.f2 ? '<span><i class="second"></i>' + p.src2 + '</span>' : '') +
      (has ? '<span class="per">' + (bars ? 'Satu batang ' + barText(d) : 'Satu titik ' + SPAN_TEXT[d.w.bucketSec]) + '</span>' : ''));
    if (bars) drawRain(d, slots, total); else drawLine(d, p);
  }

  function drawLine(d, p) {
    draw('hist', d, (T) => {
      const step = C.effectiveBucket(d.w.from, d.w.to, d.w.bucketSec) * 1000;
      const filled = C.fillBuckets(d.buckets, d.w.from, d.w.to, d.w.bucketSec);
      const byTime = new Map(filled.map((b) => [b.t, b]));
      const end = Math.max(d.now, d.latest ? d.latest.t : 0), span = end - d.viewFrom, days = span > 2 * DAY;
      const pt = (f) => filled.map((b) => [b.t + step / 2, C.isNum(b[f]) ? b[f] : null]);
      const line = (f, color, extra) => ({ type: 'line', data: pt(f), showSymbol: false, connectNulls: false, lineStyle: { width: 1.8, color, join: 'round' }, itemStyle: { color }, z: 3, ...extra });
      // Data tunggal di antara dua jeda tidak membentuk garis, jadi digambar sebagai titik.
      const dots = (f, color) => ({
        type: 'scatter', silent: true, symbolSize: 5, itemStyle: { color }, z: 4,
        data: pt(f).filter((q, k, all) => q[1] !== null && (!all[k - 1] || all[k - 1][1] === null) && (!all[k + 1] || all[k + 1][1] === null)),
      });
      const fade = { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: T.area }, { offset: 1, color: 'transparent' }] };
      const series = [line(p.f, T.ink, { areaStyle: { color: fade, origin: 'start' } }), dots(p.f, T.ink)];
      if (p.f2) series.push(line(p.f2, T.second, { lineStyle: { width: 1.5, color: T.second, type: [3, 4] }, z: 2 }), dots(p.f2, T.second));
      // Skala tidak lebih sempit dari p.span, supaya perubahan kecil tidak terlihat seperti lonjakan.
      const mm = p.span && C.minMax(filled.flatMap((b) => (p.f2 ? [b[p.f], b[p.f2]] : [b[p.f]])), (v) => v);
      const limits = mm ? C.axisRange(mm.lo, mm.hi, p.span, p.tick, p.cap) || (p.cap && mm.hi > 88 ? { max: p.cap } : {}) : {};
      return {
        grid: { left: 4, right: 16, top: 12, bottom: 0, containLabel: true }, series,
        tooltip: {
          trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: T.muted, width: 1, type: 'solid' } },
          formatter: (ps) => {
            const t = Math.floor(ps[0].axisValue / step) * step, b = byTime.get(t) || {};
            return tipTable(C.dayMonth(t) + ', ' + C.hhmm(t) + '\u2013' + C.hhmm(t + step), [[p.src, withUnit(b[p.f], p)]].concat(p.f2 ? [[p.src2, withUnit(b[p.f2], p)]] : []));
          },
        },
        xAxis: {
          type: 'time', min: d.viewFrom, max: end, minInterval: days ? DAY : span > 3 * HOUR ? HOUR : 5 * MIN,
          axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: true, lineStyle: { color: T.line } },
          axisLabel: { color: T.muted, fontSize: 12, fontFamily: FONT, margin: 12, hideOverlap: true, formatter: (v) => (days ? C.dayMonth(v) : C.hhmm(v)) },
        },
        yAxis: {
          type: 'value', scale: p.key !== 'lux', splitNumber: 4, ...limits,
          axisLabel: { color: T.muted, fontSize: 12, fontFamily: FONT, margin: 14, formatter: (v) => C.fmt(v, Number.isInteger(v) ? 0 : 1) }, splitLine: { lineStyle: { color: T.line } },
        },
      };
    });
  }

  /** Sumbu dan tooltip bersama untuk diagram batang per 10 menit, per jam, atau per hari. */
  function barOption(id, d, T, slots, series, rows) {
    const day = d.barStep === DAY;
    // Jarak label paling rapat yang masih muat (sekitar 46 px per label), selaras dengan jam WIB.
    const steps = day ? [DAY] : [10 * MIN, 30 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR].filter((s) => s >= d.barStep);
    const every = steps.find((s) => (slots.length * d.barStep) / s <= $(id).clientWidth / 46 - 1) || steps[steps.length - 1];
    return {
      grid: { left: 4, right: 10, top: 10, bottom: 0, containLabel: true }, series,
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: T.area } },
        formatter: (ps) => { const s = slots[ps[0].dataIndex]; return tipTable(day ? C.dayMonth(s.t) : C.dayMonth(s.t) + ', ' + C.hhmm(s.t) + '\u2013' + C.hhmm(s.t + d.barStep), rows(s)); },
      },
      xAxis: {
        type: 'category', data: slots.map((s) => s.t), axisLine: { show: false }, axisTick: { show: false },
        axisLabel: { color: T.muted, fontSize: 12, fontFamily: FONT, margin: 10, hideOverlap: true, interval: (i, v) => C.slotStart(Number(v), every) === Number(v), formatter: (v) => (day ? C.dayMonth(Number(v)) : C.hhmm(Number(v))) },
      },
      yAxis: { type: 'value', splitNumber: 3, axisLabel: { color: T.muted, fontSize: 12, fontFamily: FONT, margin: 14, formatter: (v) => C.fmt(v, Number.isInteger(v) ? 0 : 1) }, splitLine: { lineStyle: { color: T.line } } },
    };
  }
  const BAR = { type: 'bar', barWidth: '46%', barMaxWidth: 22 };
  const per = (d) => ({ [DAY]: 'per hari', [HOUR]: 'per jam', [10 * MIN]: 'per 10 menit' }[d ? d.barStep : HOUR]);

  function drawRain(d, slots, total) {
    draw('hist', d, (T) => {
      const o = barOption('hist', d, T, slots, [{ ...BAR, data: slots.map((s) => s.mm), itemStyle: { color: T.ink, borderRadius: 4 } }], (s) => [['Hujan', C.isNum(s.mm) ? C.fmt(s.mm, 1) + ' mm' : 'Tidak ada data']]);
      if (Math.max(0, ...slots.map((s) => s.mm || 0)) < 1) Object.assign(o.yAxis, { max: 1, interval: 0.5 });
      return o;
    });
    if (slots.length && !total) chartMsg('hist', 'Tidak ada hujan');
  }

  function renderPackets(d) {
    const has = d && d.buckets.length, tot = has ? C.totals(d.buckets) : null, all = tot ? tot.received + tot.lost : 0;
    const parts = [['direct', 'Langsung', tot ? tot.received - tot.late : null], ['late', 'Susulan', tot && tot.late], ['lost', 'Hilang', tot && tot.lost]];
    const count = (n) => (tot ? n.toLocaleString('id-ID') : '-');
    const pct = (n) => (all ? C.fmt((n / all) * 100, 1) + '%' : '-');
    setHtml($('shareList'), parts.map(([k, name, n]) => '<li><i class="' + k + '"></i>' + name + '<b>' + count(n) + (tot ? '<small>' + pct(n) + '</small>' : '') + '</b></li>').join(''));
    setText('radioAvg', tot && C.isNum(tot.rssiAvg) ? 'Rata-rata ' + C.fmt(tot.rssiAvg, 0) + ' dBm' + (C.isNum(tot.snrAvg) ? ', SNR ' + C.fmt(tot.snrAvg, 1) + ' dB' : '') : '');
    setText('packetTitle', 'Paket ' + per(d));
    draw('packets', d, (T) => {
      const slots = C.packetBars(d.buckets, d.viewFrom, d.now, d.barStep);
      return barOption('packets', d, T, slots, parts.map(([k]) => ({ ...BAR, stack: 'p', data: slots.map((s) => s[k]), itemStyle: { color: T[k], borderRadius: 3 } })),
        (s) => parts.map(([k, name]) => [name, count(s[k])]));
    });
  }

  /* ---------- Tabel ---------- */

  function renderTable(d) {
    const tb = $('tbody');
    const rows = d ? d.table.slice(0, TABLE_PAGE) : [];
    const more = d ? d.table.length > TABLE_PAGE : false;
    if (!rows.length) {
      setHtml(tb, '<tr><td class="empty" colspan="12">' + emptyText() + '</td></tr>');
    } else {
      const n = (v, dg) => C.fmt(v, dg);
      setHtml(tb, rows.map((r) => '<tr>' +
        '<td>' + C.dayMonth(r.t) + ' ' + C.hhmmss(r.t) + '</td>' +
        '<td class="num">' + (C.isNum(r.seq) ? r.seq : '-') + '</td>' +
        '<td class="num">' + n(r.temp_bme, 1) + '</td><td class="num">' + n(r.temp_dht, 1) + '</td>' +
        '<td class="num">' + n(r.hum_dht, 1) + '</td>' +
        '<td class="num">' + n(r.pressure_hpa, 1) + '</td><td class="num">' + n(r.lux, 0) + '</td>' +
        '<td class="num">' + n(r.rain_today_mm, 2) + '</td><td class="num">' + n(r.rain_rate_mmh, 2) + '</td>' +
        '<td class="num">' + n(r.rssi, 0) + '</td><td class="num">' + n(r.snr, 1) + '</td>' +
        '<td>' + (C.isLate(r) ? 'Susulan ' + C.hhmm(r.rcv) : '') + '</td>' +
        '</tr>').join(''));
    }
    $('prevPage').disabled = !d || state.tablePage === 0;
    $('nextPage').disabled = !d || !more;
    $('pageInfo').textContent = d && rows.length ? 'Halaman ' + (state.tablePage + 1) : '';
    $('csvBtn').disabled = !d || state.status !== 'ready';
  }

  async function downloadCsv() {
    const btn = $('csvBtn'), txt = $('csvText');
    const d = state.data;
    if (!d) return;
    const hideLater = (ms) => { clearTimeout(txt.timer); txt.timer = setTimeout(() => { txt.hidden = true; }, ms); };
    clearTimeout(txt.timer);
    txt.textContent = 'Menyiapkan CSV';
    txt.hidden = false;
    btn.disabled = true;
    try {
      const rows = await src.all(d.w.from, d.w.to, '*', (n) => { txt.textContent = 'Mengambil ' + n.toLocaleString('id-ID') + ' baris\u2026'; });
      const blob = new Blob([C.toCsv(rows)], { type: 'text/csv;charset=utf-8' });
      const stamp = C.csvTime(Date.now()).replace(/[-: ]/g, '').slice(0, 12);
      const name = (DEMO ? 'SIMULASI_' : '') + 'weather_' + cfg.NODE_ID + '_' + ({ today: 'hari-ini', '24h': '24jam', '7d': '7hari' })[d.range] + '_' + stamp + '.csv';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      txt.textContent = rows.length.toLocaleString('id-ID') + ' baris diunduh (' + RANGE_TEXT[d.range].toLowerCase() + ')';
      hideLater(3500);
    } catch (e) {
      txt.textContent = 'Gagal: ' + (e.message || e);
      hideLater(6000);
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------- Detak per detik: "Diterima X lalu" dan deteksi data basi ---------- */

  function tick() {
    const d = state.data;
    const recv = $('recv');
    const now = Date.now();
    if (d && d.lastRcv) {
      const age = now - d.lastRcv;
      const stale = isStale(d);
      setText('recv', stale ? 'Data terakhir ' + clock(d.lastRcv, now) : d.latest ? 'Diterima ' + C.ago(age) : 'Menunggu data baru');
      setText('nextPkt', nextPacket(d));
      if (stale !== state.stale) {
        state.stale = stale;
        renderNow(); renderDevices();
      } else if (state.wx === 'none') setText('wxText', wxSentence(d));
    } else {
      setText('recv', { loading: 'Memuat', error: 'Tidak tersambung' }[state.status] || 'Belum ada data');
    }
  }

  /* ---------- Navigasi ---------- */

  const go = (el, block) => el.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block });
  /** Warna bar browser di HP disamakan dengan bar atas halaman. */
  const paintBar = () => { document.querySelector('meta[name=theme-color]').content = getComputedStyle($('top')).getPropertyValue('--bar').trim(); };

  function setupNav() {
    const top = $('top'), paper = document.querySelector('.paper'), links = [...$('nav').children], ids = links.map((a) => a.hash.slice(1));
    const setActive = (id) => links.forEach((a, i) => {
      const on = a.hash === '#' + id;
      if (on) $('nav').style.setProperty('--i', i);
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
    });
    let lock = 0;
    links.forEach((a, i) => a.addEventListener('click', (e) => {
      e.preventDefault();
      go(i ? $(ids[i]) : document.body, 'start');
      history.replaceState(null, '', location.search + a.hash);
      setActive(ids[i]);
      lock = Date.now() + 900;
    }));
    const onScroll = () => {
      const box = top.getBoundingClientRect(), y = (el) => el.getBoundingClientRect().top, under = (el) => y(el) < box.bottom + 2;
      const tone = under(paper) ? 'light' : under($('riwayat')) ? 'dark' : 'hero';
      top.classList.toggle('stuck', window.scrollY > 0 && box.top <= parseFloat(getComputedStyle(top).top) + 0.5);
      if (top.dataset.tone !== tone) { top.dataset.tone = tone; paintBar(); }
      if (Date.now() < lock) return;
      let cur = ids[0];
      for (const id of ids) if (y($(id)) < window.innerHeight * 0.4) cur = id;
      if (window.scrollY < 8) cur = ids[0];
      else if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = ids[ids.length - 1];
      setActive(cur);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    new ResizeObserver(onScroll).observe($('main')); // tinggi halaman berubah setelah data tampil
    onScroll();
  }

  /** Tombol panah di kartu: buka datanya di Riwayat, atau di Jaringan untuk LoRa. */
  function openFrom(key) {
    if (key !== 'lora') { chooseParam(key); go($('riwayat'), 'start'); return; }
    go($('jaringan'), 'start');
    const el = $('paket');
    el.classList.remove('hit-box'); void el.offsetWidth; el.classList.add('hit-box');
  }

  function showAlerts(open) {
    $('alerts').hidden = !open;
    $('bellBtn').setAttribute('aria-expanded', String(open));
  }

  /** Tooltip grafik mini, mengikuti kursor. Di layar sentuh muncul saat diketuk. */
  function setupTips() {
    const tip = $('tip');
    let timer = null;
    const hide = () => { clearTimeout(timer); tip.hidden = true; };
    const show = (e) => {
      const zone = e.target.closest('.hit');
      if (!zone) { hide(); return; }
      if (tip.textContent !== zone.dataset.tip) tip.textContent = zone.dataset.tip;
      tip.hidden = false;
      const x = Math.max(8, Math.min(document.documentElement.clientWidth - tip.offsetWidth - 8, e.clientX - tip.offsetWidth / 2));
      const y = e.clientY - tip.offsetHeight - 14;
      tip.style.transform = 'translate(' + x.toFixed(0) + 'px,' + (y < 8 ? e.clientY + 18 : y).toFixed(0) + 'px)';
    };
    const host = $('ringkasan');
    host.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') show(e); });
    host.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
    host.addEventListener('click', (e) => { if (e.pointerType && e.pointerType !== 'mouse') { show(e); clearTimeout(timer); timer = setTimeout(hide, 2500); } });
    window.addEventListener('scroll', hide, { passive: true });
  }

  /* ---------- Event ---------- */

  function chooseParam(key) {
    state.param = key;
    writePref('ws-param', key);
    markChoice();
    animateCharts('hist');
    renderHistory(state.data);
  }

  function setupEvents() {
    $('ranges').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      state.range = b.dataset.range;
      animateCharts('hist', 'packets');
      state.tablePage = 0;
      writePref('ws-range', state.range);
      markChoice();
      refresh();
    });
    $('tiles').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) chooseParam(b.dataset.param); });
    $('ringkasan').addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b) openFrom(b.dataset.open); });
    $('bellBtn').addEventListener('click', () => showAlerts($('alerts').hidden));
    document.addEventListener('click', (e) => { if (!e.target.closest('#alerts, #bellBtn')) showAlerts(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('alerts').hidden) { showAlerts(false); $('bellBtn').focus(); } });
    $('resetBtn').addEventListener('click', toggleReset);
    $('resetNote').addEventListener('click', (e) => { if (e.target.closest('button')) toggleReset(); });
    $('csvBtn').addEventListener('click', downloadCsv);
    $('copyBtn').addEventListener('click', copyReadout);
    $('prevPage').addEventListener('click', () => { if (state.tablePage > 0) { state.tablePage--; refresh(); } });
    $('nextPage').addEventListener('click', () => { state.tablePage++; refresh(); });
    $('stateMsg').addEventListener('click', (e) => { if (e.target.closest('[data-act="retry"]')) refresh(); });
    document.addEventListener('visibilitychange', followTab);
    if (document.hidden) followTab();
  }

  /** Hentikan pembaruan setelah tab lama tidak dilihat, dan susul data yang terlewat saat dibuka lagi. */
  function followTab() {
    clearTimeout(state.hideTimer);
    if (document.hidden) {
      if (src && src.pause) state.hideTimer = setTimeout(() => src.pause(), HIDE_MS);
      return;
    }
    if (src && src.resume) src.resume();
    scheduleRefresh();
  }

  /* ---------- Mulai ---------- */

  const sky = window.WSSky.create($('sky'), $('ringkasan'), $('middle'));
  renderFrame();
  passClicks();
  setupEvents();
  setupTips();
  setupNav();
  // Grafik digambar saat pertama kali terlihat, supaya garis dan batangnya bergerak di depan mata.
  const watch = new IntersectionObserver((list) => {
    for (const e of list) if (e.isIntersecting) { watch.unobserve(e.target); seen[e.target.id] = true; renderCharts(); }
  }, { threshold: 0.2 });
  watch.observe($('hist')); watch.observe($('packets'));
  renderAll();
  setTimeout(openPage, 1500);
  setInterval(tick, 1000);
  // ECharts menyimpan lebar teks yang pertama diukur, jadi grafik menunggu font (paling lama 1,5 detik).
  const startCharts = () => { if (!fontReady) { fontReady = true; renderCharts(); } };
  if (document.fonts) document.fonts.load('12px Inter').then(startCharts, startCharts); else startCharts();
  setTimeout(startCharts, 1500);
  // Geser jendela waktu dan kejadian walau tidak ada data baru.
  setInterval(() => { if (!document.hidden) scheduleRefresh(); }, 5 * 60 * 1000);
  if (src) {
    src.subscribe(
      () => scheduleRefresh(),
      (conn) => { state.conn = conn; renderDevices(); }
    );
    refresh();
  }

  // Pegangan untuk pengujian/diagnosis di konsol (tidak mengubah data).
  window.WSApp = { state, renderAll, refresh, scheduleRefresh, src, sky };
})();
