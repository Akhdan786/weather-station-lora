// Server lokal yang menjalankan handler ingest asli di atas PostgREST palsu (data di memori).
// Untuk mencoba scripts/test-ingest.* tanpa menyentuh Supabase:
//   node tests/mock-ingest-server.mjs
//   (terminal lain) DEVICE_TOKEN=token-uji-123 INGEST_URL=http://localhost:54321/functions/v1/ingest bash scripts/test-ingest.sh
import http from 'node:http';
import { setupFakeSupabase } from './fake-supabase.mjs';

const fake = setupFakeSupabase();
const { handler } = await import('../supabase/functions/ingest/index.ts');

const PORT = Number(process.env.PORT || 54321);
http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!req.url.startsWith('/functions/v1/ingest')) { res.writeHead(404); return res.end(); }
  const r = await handler(new Request('http://localhost' + req.url, {
    method: req.method, headers: req.headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
  }));
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(await r.text());
  console.log(req.method, r.status, 'tersimpan:', fake.store.size);
}).listen(PORT, () => console.log('mock ingest di http://localhost:' + PORT + '/functions/v1/ingest (token: token-uji-123)'));
