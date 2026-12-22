// Lingkungan palsu untuk menjalankan supabase/functions/ingest/index.ts di Node (tanpa Deno/Supabase).
// - globalThis.Deno: env + serve (menangkap handler)
// - fetch ke /rest/v1/readings: meniru PostgREST insert dengan on_conflict + ignore-duplicates
// Node >= 22.18 bisa mengimpor file .ts secara langsung (type stripping).

export function setupFakeSupabase({ env = {} } = {}) {
  const store = new Map(); // key node_id|epoch -> row
  const calls = [];
  const opts = { mode: 'ok', rejectSeq: null };
  const envMap = {
    DEVICE_TOKEN: 'token-uji-123',
    SUPABASE_URL: 'http://fake.supabase.local',
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_fake' }),
    ...env,
  };
  globalThis.Deno = {
    env: { get: (k) => envMap[k] },
    serve: (h) => { globalThis.__ingestHandler = h; },
  };
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ url: u.pathname + u.search, headers: init.headers });
    if (opts.mode === 'down') throw new TypeError('fetch failed');
    if (opts.mode === 'fail500') return new Response('{"message":"internal"}', { status: 500 });
    if (u.pathname !== '/rest/v1/readings' || init.method !== 'POST') return new Response('not found', { status: 404 });
    if (init.headers.apikey !== 'sb_secret_fake') return new Response('{"message":"Invalid API key"}', { status: 401 });
    if (init.headers.Authorization) return new Response('{"message":"unexpected Authorization"}', { status: 401 });
    const rows = JSON.parse(init.body);
    // Simulasi constraint database: satu nilai seq tertentu ditolak -> seluruh statement gagal (400)
    if (opts.rejectSeq !== null && rows.some((r) => r.seq === opts.rejectSeq)) {
      return new Response('{"code":"23514","message":"violates check constraint"}', { status: 400 });
    }
    const inserted = [];
    for (const r of rows) {
      const key = r.node_id + '|' + Date.parse(r.measured_at);
      if (store.has(key)) continue; // ON CONFLICT DO NOTHING
      store.set(key, { ...r, received_at: new Date().toISOString() });
      inserted.push({ node_id: r.node_id, measured_at: r.measured_at });
    }
    return new Response(JSON.stringify(inserted), { status: 201, headers: { 'Content-Type': 'application/json' } });
  };
  return { store, calls, opts, envMap };
}
