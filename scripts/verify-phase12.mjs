#!/usr/bin/env node
/**
 * Phase 12-14 live checks against a deployed FreshBridge endpoint.
 *
 *   node scripts/verify-phase12.mjs prepare   publish synthetic demo listings and refresh NGO windows
 *   node scripts/verify-phase12.mjs storage   S3 versions, presigned URL, and refused access (T4)
 *   node scripts/verify-phase12.mjs agent     in-app Agent: discovery, chained calls, human confirmation
 *   node scripts/verify-phase12.mjs mcp       401/403 handling, tools/list and tool calls over /mcp
 *   node scripts/verify-phase12.mjs token F   write a read-only MCP token for Claude/Codex to file F (mode 600)
 *
 * Environment: BASE_URL, DEMO_PASSWORD. Uses synthetic accounts only. Tokens and URL signatures are never printed.
 */
import { writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

const BASE_URL = (process.env['BASE_URL'] ?? 'http://localhost').replace(/\/$/, '');
const PASSWORD = process.env['DEMO_PASSWORD'] ?? 'FreshBridge!Demo2026';
const NGO_USER = '20000000-0000-4000-8000-000000000003';
const NGO_ORG = '10000000-0000-4000-8000-000000000003';
const READ_SCOPES = ['listings:read', 'matches:read', 'capacity:read', 'allocations:propose'];
let failures = 0;

function check(ok, name, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
  return ok;
}

// Built-in fetch gives up after 5 minutes without response headers. An Agent run on a CPU model can take longer.
function send(url, { method, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('https:') ? httpsRequest : httpRequest)(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function api(method, path, { token, body, headers = {} } = {}) {
  const { status, text } = await send(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text.slice(0, 200) };
  }
  return { status, body: parsed };
}

async function login(email) {
  const res = await api('POST', '/api/v1/auth/login', { body: { email, password: PASSWORD } });
  if (res.status !== 200) throw new Error(`Login failed for ${email}: HTTP ${res.status}`);
  return res.body.accessToken;
}

async function issueToken(scopes, label, ttlSeconds) {
  const admin = await login('admin@freshbridge.example');
  const res = await api('POST', '/api/v1/mcp/tokens', {
    token: admin,
    body: { userId: NGO_USER, organizationId: NGO_ORG, scopes, label, ttlSeconds },
  });
  if (res.status !== 201) throw new Error(`MCP token issuance failed: HTTP ${res.status}`);
  return res.body.token;
}

async function prepare() {
  const donor = await login('donor@freshmart.example');
  const ngo = await login('ngo@hopekitchen.example');
  const { categories } = (await api('GET', '/api/v1/catalog/categories', { token: donor })).body;
  const id = (code) => categories.find((category) => category.code === code).id;
  const at = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();

  const capabilities = await api('PUT', '/api/v1/organizations/me/capabilities', {
    token: ngo,
    body: {
      supportsAmbient: true,
      supportsChilled: true,
      supportsFrozen: false,
      pickupWindowStart: at(-2),
      pickupWindowEnd: at(72),
      capacities: [
        { categoryId: id('PRODUCE'), unit: 'KG', maxCapacity: 100 },
        { categoryId: id('BAKERY'), unit: 'UNIT', maxCapacity: 200 },
      ],
    },
  });
  check(capabilities.status === 200, 'NGO pickup window refreshed', `HTTP ${capabilities.status}`);

  const demo = [
    ['Fresh tomatoes and cucumbers', 'PRODUCE', 'KG', 40],
    ['Mixed leafy greens', 'PRODUCE', 'KG', 25],
    ['Packaged bread rolls', 'BAKERY', 'UNIT', 60],
  ];
  const ids = [];
  for (const [title, category, unit, quantity] of demo) {
    const created = await api('POST', '/api/v1/listings', {
      token: donor,
      body: {
        categoryId: id(category),
        title,
        description: 'Synthetic demo surplus',
        storageType: 'AMBIENT',
        unit,
        totalQuantity: quantity,
        pickupWindowStart: at(1),
        pickupWindowEnd: at(48),
        expiresAt: at(60),
        pickupInstructionsPrivate: 'Synthetic dock 4, ask for the demo operator',
      },
    });
    const published = await api('POST', `/api/v1/listings/${created.body?.id}/publish`, { token: donor });
    check(published.status === 200, `published "${title}"`, `${quantity} ${unit}`);
    ids.push(created.body?.id);
  }
  return { donor, ngo, ids };
}

async function storage() {
  const { donor, ids } = await prepare();
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
  const first = Buffer.concat([header, Buffer.from('version-1')]);
  const second = Buffer.concat([header, Buffer.from('version-2-replacement')]);

  const upload = await api('POST', '/api/v1/media/upload', {
    token: donor,
    body: {
      listingId: ids[0],
      filename: 'demo.png',
      mimeType: 'image/png',
      contentBase64: first.toString('base64'),
      displayOrder: 0,
    },
  });
  check(upload.status === 201, 'upload through the API', `HTTP ${upload.status}`);
  const media = `/api/v1/media/${upload.body.id}`;
  const replaced = await api('PUT', media, {
    token: donor,
    body: { mimeType: 'image/png', contentBase64: second.toString('base64') },
  });
  check(replaced.status === 200, 'same object replaced', `HTTP ${replaced.status}`);

  const { versions } = (await api('GET', `${media}/versions`, { token: donor })).body;
  check(versions.length >= 2, 'S3 version history', versions.map((v) => `${v.versionId.slice(0, 8)}... ${v.sizeBytes} B latest=${v.isLatest}`).join(' | '));

  const old = versions.find((version) => !version.isLatest);
  const signed = await api('GET', `${media}/presigned-url?versionId=${encodeURIComponent(old.versionId)}`, { token: donor });
  const url = new URL(signed.body.url);
  const download = await fetch(url);
  const bytes = Buffer.from(await download.arrayBuffer());
  check(download.status === 200 && bytes.equals(first), 'presigned URL returns the PRIOR version', `HTTP ${download.status} from ${url.host}, expires in ${signed.body.expiresIn}s`);

  const unsigned = await fetch(`${url.origin}${url.pathname}`);
  check(unsigned.status === 403, 'same object without a signature is refused', `HTTP ${unsigned.status}`);
  const anonymous = await api('GET', `${media}/versions`);
  check(anonymous.status === 401, 'API media route without a login is refused', `HTTP ${anonymous.status}`);
}

async function agent() {
  const { ngo, donor } = await prepare();
  console.log('Agent request: "Find 20 KG of fresh produce for my NGO and propose a plan."');
  const startedAt = Date.now();
  const run = await api('POST', '/api/v1/agent/runs', {
    token: ngo,
    body: { prompt: 'Find 20 KG of fresh produce for my NGO and propose a plan.' },
  });
  console.log(`Agent finished in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  if (!check(run.status === 201, 'Agent run', `HTTP ${run.status} ${run.body?.status ?? run.body?.error?.code ?? ''}`)) return;
  for (const [index, call] of run.body.toolCalls.entries()) {
    console.log(`  ${index + 1}. ${call.toolName} ${JSON.stringify(call.arguments)} -> ${call.status}: ${call.resultSummary}`);
  }
  check(run.body.toolCalls.filter((call) => call.status === 'SUCCESS').length >= 2, 'at least two chained tool calls');
  if (!check(run.body.status === 'AWAITING_CONFIRMATION', 'Agent stops before any write', run.body.status)) return;

  const item = run.body.preview.items[0];
  console.log(`  Preview: ${item.proposedQuantity} ${item.unit} of "${item.listingTitle}"`);
  const confirmed = await api('POST', '/api/v1/agent/confirmations', {
    token: ngo,
    body: {
      runId: run.body.id,
      listingId: item.listingId,
      requestedQuantity: item.proposedQuantity,
      unit: item.unit,
      idempotencyKey: `phase12-agent-${Date.now()}`,
      confirmed: true,
    },
  });
  check(confirmed.status === 201 && confirmed.body.status === 'PENDING_DONOR_DECISION', 'write happens only after human confirmation', `HTTP ${confirmed.status} ${confirmed.body?.status ?? JSON.stringify(confirmed.body?.error ?? {})}`);
  const seen = await api('GET', '/api/v1/reservations', { token: donor });
  check(seen.body.reservations.some((r) => r.listingId === item.listingId && r.status === 'PENDING_DONOR_DECISION'), 'donor sees the pending request and stays the only approver');
}

async function rpc(token, method, params = {}) {
  return api('POST', '/mcp', {
    token,
    headers: { accept: 'application/json, text/event-stream' },
    body: { jsonrpc: '2.0', id: 1, method, params },
  });
}

async function mcp() {
  const missing = await rpc(null, 'tools/list');
  check(missing.status === 401, 'missing token', `HTTP ${missing.status}`);
  const wrong = await rpc('not-a-valid-token', 'tools/list');
  check(wrong.status === 401, 'invalid token', `HTTP ${wrong.status}`);

  const limited = await issueToken(['listings:read'], 'phase12 scope check', 600);
  const listed = await rpc(limited, 'tools/list');
  const tools = listed.body?.result?.tools ?? [];
  check(tools.length >= 3, 'tools/list discovered', tools.map((tool) => `${tool.name}(${tool.annotations?.readOnlyHint ? 'read' : 'write'})`).join(', '));
  check(tools.every((tool) => tool.description && tool.inputSchema?.type === 'object'), 'every tool has a description and a typed schema');

  const search = await rpc(limited, 'tools/call', { name: 'search_listings', arguments: { unit: 'KG' } });
  const count = search.body?.result?.structuredContent?.listings?.length ?? 0;
  check(count > 0, 'search_listings returns live data', `${count} listings`);
  const paged = await rpc(limited, 'tools/call', { name: 'search_listings', arguments: { pageSize: 1 } });
  const page = paged.body?.result?.structuredContent;
  check(page?.listings?.length === 1 && page.total >= 1, 'pageSize limits the result', `${page?.listings?.length} of ${page?.total}`);
  const forbidden = await rpc(limited, 'tools/call', { name: 'get_recipient_capacity', arguments: {} });
  check(forbidden.body?.result?.isError === true, 'tool outside the token scope is refused', forbidden.body?.result?.content?.[0]?.text ?? '');
  const invalid = await rpc(limited, 'tools/call', { name: 'search_listings', arguments: { unit: 'TONS' } });
  check(invalid.body?.result?.isError === true || Boolean(invalid.body?.error), 'invalid input is rejected by the schema');
}

const [mode, file] = process.argv.slice(2);
const modes = { prepare, storage, agent, mcp };
console.log(`Target: ${BASE_URL}  ${new Date().toISOString()}`);
if (mode === 'token' && file) {
  await writeFile(file, await issueToken(READ_SCOPES, 'external read-only MCP client', 7 * 24 * 3600), { mode: 0o600 });
  console.log(`Read-only MCP token written to ${file} (7 days). It was not printed.`);
} else if (modes[mode]) {
  await modes[mode]();
  console.log(failures === 0 ? `Result: ${mode} PASS` : `Result: ${mode} FAIL (${failures})`);
  process.exitCode = failures === 0 ? 0 : 1;
} else {
  console.error('Usage: node scripts/verify-phase12.mjs <prepare|storage|agent|mcp|token FILE>');
  process.exitCode = 2;
}
