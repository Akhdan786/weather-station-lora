/*
 * Weather Station LoRa - ikon kondisi cuaca dan efek latar bagian utama.
 * Gerakannya ada di css/style.css dan hanya memakai transform dan opacity. Hujan digambar di satu canvas.
 */
(function (root) {
  'use strict';

  /* ---------- Ikon garis 64 x 64, satu untuk tiap kondisi, dan "load" selama data dimuat ---------- */

  // Tiap bagian yang bergerak menjadi lapisan <svg> sendiri, supaya browser cukup menggesernya tanpa menggambar ulang.
  const layer = (paths, cls, i) => '<svg viewBox="0 0 64 64"' + (cls ? ' class="' + cls + '" style="--i:' + (i || 0) + '"' : '') + '>' + paths + '</svg>';
  const path = (d) => '<path d="' + d + '"/>';
  const CLOUD = path('M19 45.5a10 10 0 0 1-1.7-19.8 14.5 14.5 0 0 1 28-2.6A11.3 11.3 0 0 1 46.5 45.5Z'), SUN = '<circle cx="32" cy="32" r="11.5"/>';
  const cloud = (x, y) => layer('<g transform="translate(' + x + ' ' + y + ')">' + CLOUD + '</g>');
  const drops = (list) => list.map(([x, y, len], i) => layer(path('M' + x + ' ' + y + 'l' + (-len * 0.3).toFixed(1) + ' ' + len), 'w-drop', i)).join('');
  const dots = (list) => list.map(([x, y], i) => layer(path('M' + x + ' ' + y + 'h.01'), 'w-dot', i)).join('');
  const RAYS = [0, 45, 90, 135, 180, 225, 270, 315];
  const ring = (r) => RAYS.map((a) => [32 + r * Math.cos((a * Math.PI) / 180), 32 + r * Math.sin((a * Math.PI) / 180)].map((v) => v.toFixed(1)));

  const ICON = {
    clear: layer(RAYS.map((a) => '<path d="M32 13V6.5" transform="rotate(' + a + ' 32 32)"/>').join(''), 'w-turn') + layer(SUN),
    cloudy: layer(path('M36.5 17.2a9.6 9.6 0 0 1 17.6 3.5 7.6 7.6 0 0 1 2.4 13.6'), 'w-back') + cloud(-3, 5),
    rain: cloud(0, -8) + drops([[23, 45, 9], [34, 45, 9], [45, 45, 9]]),
    storm: cloud(0, -10) + drops([[19, 42, 13], [27, 45, 13], [35, 42, 13], [43, 45, 13], [50, 42, 11]]),
    dim: layer(path('M32 14v6.5M15.7 21.7l4.6 4.6M48.3 21.7l-4.6 4.6'), 'w-back') + layer(path('M20 44a12 12 0 0 1 24 0M8 44h48M20 52h24')),
    dark: layer(SUN) + dots(ring(22)),
    night: layer(path('M50.5 38.6A21 21 0 1 1 28.6 11.8a16.6 16.6 0 0 0 21.9 26.8Z')) + dots([[45, 14], [55, 24], [41, 25]]),
    unread: layer(path('M32 13V6.5M32 57.5V51M13 32H6.5M57.5 32H51M45.4 18.6l4.6-4.6M14 50l4.6-4.6'), 'w-back') + layer(path('M24 23.8a11.5 11.5 0 0 0 16.2 16.4M29.5 20.8a11.5 11.5 0 0 1 13.7 13.7M12 12l40 40')),
    none: layer(path('M32 34v21M25 55h14M22.4 20.4a13.6 13.6 0 0 0 0 19.2M41.6 20.4a13.6 13.6 0 0 1 1.6 17M15 13a24 24 0 0 0 0 34M49 13a24 24 0 0 1 3.4 29.5M12 12l40 40') + '<circle cx="32" cy="30" r="3.4"/>'),
    load: layer(path('M32 34v21M25 55h14M22.4 20.4a13.6 13.6 0 0 0 0 19.2M41.6 20.4a13.6 13.6 0 0 1 0 19.2M15 13a24 24 0 0 0 0 34M49 13a24 24 0 0 1 0 34') + '<circle cx="32" cy="30" r="3.4"/>'),
  };

  /* ---------- Efek latar ---------- */

  const SLANT = 0.17;              // kemiringan garis hujan
  const SMALL = 760;               // lebar layar HP, sama dengan di css/style.css
  const LAYERS = [[0.2, 0.9], [0.34, 1.1], [0.5, 1.4]]; // jauh ke dekat: [kepekatan, tebal garis]

  /**
   * sky = lapisan latar, hero = bagian utama, text = kolom alat ukur (hujan dibuat samar di belakangnya).
   * set(wx, rate) dipanggil saat kondisi atau intensitas hujan berubah.
   */
  function create(sky, hero, text) {
    const calm = root.matchMedia('(prefers-reduced-motion: reduce)');
    const canvas = sky.querySelector('canvas'), ctx = canvas.getContext('2d');
    let wx = 'none', rate = 0, seen = true, w = 0, h = 0, drops = [], frame = 0, last = 0, hole = null, color = '', beatTimer = 0;

    const clouds = sky.querySelector('.clouds'), [above, around] = hero.querySelectorAll('.stars');
    const add = (host, style) => {
      const e = document.createElement('i');
      for (const k of Object.keys(style)) e.style.setProperty(k, style[k]);
      host.append(e);
    };
    // Awan: [tinggi, letak mendatar, ukuran, lama melintas dalam detik]. Letaknya juga dipakai saat gerakan dimatikan.
    for (const [y, x, k, s] of [[-3, 6, 1, 110], [14, 58, 0.9, 150], [30, 34, 0.8, 130], [52, -8, 1.05, 160], [58, 66, 1.05, 120], [76, 22, 0.85, 140]]) {
      add(clouds, { '--y': y + '%', '--x': x + 'vw', '--k': k, 'animation-duration': s + 's', 'animation-timing-function': 'steps(' + s * 15 + ')',
        'animation-delay': -Math.round(((x + 40) / 140) * s) + 's' });
    }
    // Bintang hanya di tempat tanpa tulisan: di bar atas sebelah kanan nama, dan di luar lingkaran alat ukur.
    // Letaknya tetap sama tiap kali halaman dibuka.
    let seed = 17;
    const rnd = () => (seed = (seed * 1103 + 377) % 10007) / 10007;
    const star = (host, i, left, top) => { const s = (1.6 + rnd() * 1.6).toFixed(1) + 'px'; add(host, { '--i': i, left, top, width: s, height: s }); };
    for (let i = 0; i < 20; i++) star(above, i, 'calc(212px + (100% - 220px) * ' + rnd().toFixed(3) + ')', (5 + rnd() * 78).toFixed(0) + 'px');
    for (let i = 0; i < 20; i++) {
      // x dan y dalam jari-jari alat ukur. Delapan yang pertama dekat dengan lingkaran, jadi muat di layar sempit.
      const near = i < 8, x = near ? 0.72 + rnd() * 0.36 : 1.14 + rnd() * 0.46, edge = near ? Math.sqrt(1.25 - x * x) : -0.42;
      const y = -(edge + rnd() * (1.04 - edge));
      star(around, i, (50 + (i % 2 ? 47.2 : -47.2) * x).toFixed(1) + '%', ((212 + 200 * y) / 3.18).toFixed(1) + '%');
    }

    const raining = () => wx === 'rain' || wx === 'storm';
    /** Jumlah garis mengikuti mm/jam; layar sempit mendapat lebih sedikit. */
    const count = () => Math.round(Math.min(260, 40 + rate * 5) * Math.max(0.3, Math.min(1.25, w / 1400)));
    const drop = (y) => ({ x: Math.random() * (w + h * SLANT), y, z: Math.random() });

    function size() {
      const k = Math.min(root.devicePixelRatio || 1, 1.5);
      w = sky.clientWidth; h = sky.clientHeight;
      canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
      ctx.setTransform(k, 0, 0, k, 0, 0);
      drops = [];
      place(); update();
    }
    /** Posisi kolom alat ukur terhadap canvas; berubah saat halaman digulir di layar pendek. */
    function place() {
      if (!raining()) return;
      const a = canvas.getBoundingClientRect(), b = text.getBoundingClientRect();
      hole = { x: b.left - a.left + b.width / 2, y: b.top - a.top + b.height * 0.56, rx: Math.min(330, b.width * 0.62), ry: b.height * 0.56 };
    }

    function paint() {
      const base = w < SMALL ? 17 : 10; // geserannya lebih jauh pada 30 gambar per detik, jadi garisnya lebih panjang
      ctx.clearRect(0, 0, w, h);
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      LAYERS.forEach(([alpha, width], g) => {
        ctx.globalAlpha = alpha; ctx.lineWidth = width;
        ctx.beginPath();
        for (const p of drops) {
          if (Math.floor(p.z * 3) !== g) continue;
          const x = p.x - p.y * SLANT, len = base + 14 * p.z + Math.min(8, rate / 5);
          ctx.moveTo(x, p.y); ctx.lineTo(x - len * SLANT, p.y + len);
        }
        ctx.stroke();
      });
      // Samarkan di belakang teks alat ukur dan bar atas.
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'destination-out';
      const fade = (g, x, y, W, H) => { g.addColorStop(0, 'rgba(0,0,0,.72)'); g.addColorStop(0.55, 'rgba(0,0,0,.6)'); g.addColorStop(1, 'transparent'); ctx.fillStyle = g; ctx.fillRect(x, y, W, H); };
      if (hole) {
        ctx.save(); ctx.translate(hole.x, hole.y); ctx.scale(hole.rx, hole.ry);
        fade(ctx.createRadialGradient(0, 0, 0, 0, 0, 1), -1, -1, 2, 2);
        ctx.restore();
      }
      fade(ctx.createLinearGradient(0, 0, 0, 110), 0, 0, w, 110);
      ctx.globalCompositeOperation = 'source-over';
    }

    function step(t) {
      frame = requestAnimationFrame(step);
      if (t - last < (w < SMALL ? 26 : 12)) return; // paling banyak 60 gambar per detik; di HP 30, supaya tetap rata di HP yang lambat
      const dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      for (const p of drops) {
        p.y += (620 + 430 * p.z + Math.min(40, rate) * 6) * dt;
        if (p.y > h + 4) Object.assign(p, drop(-30 - Math.random() * 60));
      }
      paint();
    }

    /** Samakan ketukan semua gerakan pelan, supaya kaca di atasnya dihitung ulang 15 kali per detik saja. */
    function sync() {
      const beat = 1000 / 15;
      for (const a of hero.getAnimations({ subtree: true })) {
        if (a.startTime !== null && a.effect.getComputedTiming().iterations === Infinity) a.startTime = Math.round(a.startTime / beat) * beat;
      }
    }

    /** Jalankan atau hentikan. Berhenti saat tab tidak dibuka, bagian utama tidak terlihat, atau tidak ada data. */
    function update() {
      const live = seen && !document.hidden && wx !== 'none';
      hero.classList.toggle('is-still', !live);
      clearTimeout(beatTimer); beatTimer = setTimeout(sync, 200);
      cancelAnimationFrame(frame); frame = 0;
      if (!raining() || !w) { drops = []; return; }
      color = getComputedStyle(sky).getPropertyValue('--rain').trim();
      const n = count(), first = !drops.length;
      drops.length = Math.min(drops.length, n);
      while (drops.length < n) drops.push(drop(first ? Math.random() * h : -30 - Math.random() * h));
      if (calm.matches) paint(); // satu gambar diam
      else if (live) { last = performance.now(); frame = requestAnimationFrame(step); }
    }

    new ResizeObserver(size).observe(sky);
    new IntersectionObserver((list) => { seen = list[list.length - 1].isIntersecting; update(); }).observe(hero);
    document.addEventListener('visibilitychange', update);
    calm.addEventListener('change', update);
    root.addEventListener('scroll', () => { if (frame) place(); }, { passive: true });

    return {
      set(nextWx, nextRate) {
        const v = nextRate || 0;
        if (nextWx === wx && v === rate) return;
        wx = nextWx; rate = v;
        place(); update();
      },
      info: () => ({ wx, rate, drops: drops.length, running: !!frame }), // untuk pengujian
    };
  }

  root.WSSky = { ICON, create };
})(window);
