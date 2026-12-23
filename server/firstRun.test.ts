import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const tmpDb = path.join(os.tmpdir(), `vyparcraft-firstrun-${Date.now()}.db`);
process.env.VYPARCRAFT_DB_PATH = tmpDb;

let server: Server;
let baseUrl = '';

before(async () => {
  const { startServer } = await import('./index.ts');
  server = startServer(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}/api`;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  const { db } = await import('./db.ts');
  db.close();
  for (const suffix of ['', '-shm', '-wal']) fs.rmSync(tmpDb + suffix, { force: true });
});

async function apiJson<T>(p: string, method = 'GET', body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(baseUrl + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

describe('First run: no demo data, create your own company', () => {
  it('fresh database has zero companies (no Sample Traders auto-created)', async () => {
    const companies = await apiJson<Array<{ name: string }>>('/companies');
    assert.equal(companies.status, 200);
    assert.equal(companies.data.length, 0);
  });

  it('create-company flow works with GSTIN optional', async () => {
    const created = await apiJson<{ id: number; name: string; gstin: string; registration_type: string }>(
      '/companies',
      'POST',
      {
        name: 'Sharma Traders',
        gstin: '',
        state_code: '23',
        state_name: 'Madhya Pradesh',
        registration_type: 'regular',
        fy_start: '2026-04-01',
      },
    );
    assert.equal(created.status, 201);
    assert.equal(created.data.name, 'Sharma Traders');

    const companies = await apiJson<Array<{ name: string }>>('/companies');
    assert.equal(companies.data.length, 1);
    assert.equal(companies.data[0].name, 'Sharma Traders');
  });

  it('bad GSTIN is rejected, unregistered clears GSTIN', async () => {
    const bad = await apiJson<{ error: string }>('/companies', 'POST', {
      name: 'Bad GSTIN Co',
      gstin: '12345',
      state_code: '23',
      registration_type: 'regular',
    });
    assert.equal(bad.status, 400);

    const unreg = await apiJson<{ gstin: string; registration_type: string }>('/companies', 'POST', {
      name: 'Chhoti Dukaan',
      gstin: '23ABCDE1234F1Z5',
      state_code: '23',
      state_name: 'Madhya Pradesh',
      registration_type: 'unregistered',
      fy_start: '2026-04-01',
    });
    assert.equal(unreg.status, 201);
    assert.equal(unreg.data.gstin, '');
  });

  it('demo data loads only on explicit request and does not duplicate', async () => {
    const before = await apiJson<Array<{ name: string }>>('/companies');
    assert.ok(!before.data.some((c) => c.name.includes('Sample Traders')));

    const demo = await apiJson<{ id: number; name: string }>('/demo-data', 'POST', {});
    assert.equal(demo.status, 201);
    assert.ok(demo.data.name.includes('Sample Traders'));

    const again = await apiJson<{ id: number }>('/demo-data', 'POST', {});
    assert.equal(again.data.id, demo.data.id);

    const after = await apiJson<Array<{ name: string }>>('/companies');
    assert.equal(after.data.filter((c) => c.name.includes('Sample Traders')).length, 1);
    // User companies untouched
    assert.ok(after.data.some((c) => c.name === 'Sharma Traders'));
  });
});
