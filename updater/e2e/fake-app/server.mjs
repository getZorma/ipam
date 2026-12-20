// Health-Server der App-Attrappe (nur E2E).
import { readFileSync } from 'node:fs';
import http from 'node:http';
import mysql from 'mysql2/promise';

const version = process.env.APP_VERSION;
const healthy = process.env.APP_HEALTHY !== '0';
const expected = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')).entries.length;
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: readFileSync(process.env.DB_PASSWORD_FILE, 'utf8').trim(),
  database: process.env.DB_NAME,
  connectionLimit: 2,
});

async function ready() {
  try {
    const [rows] = await pool.query(
      "SELECT state_key, value FROM system_state WHERE state_key IN ('schema_meta','maintenance')",
    );
    const map = Object.fromEntries(rows.map((r) => [r.state_key, JSON.parse(r.value)]));
    const schemaVersion = map.schema_meta?.schemaVersion ?? null;
    const compatible = schemaVersion !== null && schemaVersion >= expected;
    return {
      status: healthy && compatible ? 'ok' : 'unavailable',
      version,
      db: 'ok',
      schemaVersion,
      expectedSchemaVersion: expected,
      schemaCompatible: compatible,
      maintenance: map.maintenance?.enabled === true,
    };
  } catch {
    return {
      status: 'unavailable',
      version,
      db: 'error',
      schemaVersion: null,
      expectedSchemaVersion: expected,
      schemaCompatible: false,
      maintenance: false,
    };
  }
}

http
  .createServer(async (req, res) => {
    if (req.url === '/api/health/live') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
      return;
    }
    if (req.url === '/api/health/ready') {
      const body = await ready();
      res
        .writeHead(body.status === 'ok' ? 200 : 503, { 'content-type': 'application/json' })
        .end(JSON.stringify(body));
      return;
    }
    res.writeHead(404).end();
  })
  .listen(3000);
