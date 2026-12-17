import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE_URL = process.env['BASE_URL'] ?? 'http://localhost';
const PASSWORD = process.env['DEMO_PASSWORD'] ?? 'FreshBridge!Demo2026';

async function json(pathname, init = {}) {
  const res = await fetch(`${BASE_URL}${pathname}`, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`${pathname} -> HTTP ${res.status}: ${JSON.stringify(body)}`);
  }
  return body;
}

async function login(email) {
  const body = await json('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  console.log(`PASS login ${email}`);
  return body.accessToken;
}

async function createListing(donorToken) {
  const catalog = await json('/api/v1/catalog/categories', {
    headers: { authorization: `Bearer ${donorToken}` },
  });
  const areas = await json('/api/v1/catalog/service-areas', {
    headers: { authorization: `Bearer ${donorToken}` },
  });
  const produce = catalog.categories.find((category) => category.code === 'PRODUCE');
  const central = areas.serviceAreas.find((area) => area.code === 'AREA-CENTRAL');

  const now = Date.now();
  const listing = await json('/api/v1/listings', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${donorToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      categoryId: produce.id,
      serviceAreaId: central.id,
      title: 'Phase 11 Manual MCP Verification Produce',
      description: 'Synthetic listing for manual MCP verification',
      storageType: 'AMBIENT',
      unit: 'KG',
      totalQuantity: 50,
      availableQuantity: 50,
      pickupWindowStart: new Date(now + 30 * 60_000).toISOString(),
      pickupWindowEnd: new Date(now + 3 * 60 * 60_000).toISOString(),
      expiresAt: new Date(now + 12 * 60 * 60_000).toISOString(),
      pickupInstructionsPrivate: 'Phase 11 manual MCP verification',
    }),
  });

  await json(`/api/v1/listings/${listing.id}/publish`, {
    method: 'POST',
    headers: { authorization: `Bearer ${donorToken}` },
  });

  console.log(`PASS create and publish listing ${listing.id}`);
  return listing.id;
}

async function issueMcpToken(adminToken) {
  const body = await json('/api/v1/mcp/tokens', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      userId: '20000000-0000-4000-8000-000000000003',
      organizationId: '10000000-0000-4000-8000-000000000003',
      scopes: ['listings:read'],
      label: 'Phase 11 manual MCP verification',
      ttlSeconds: 900,
    }),
  });
  console.log('PASS issue MCP token');
  return body.token;
}

async function verifyMcp(token) {
  const missing = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  });
  console.log(missing.status === 401 ? 'PASS MCP missing token rejected' : 'FAIL MCP missing token rejected');

  const invalid = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer phase11-invalid-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  });
  console.log(invalid.status === 401 ? 'PASS MCP invalid token rejected' : 'FAIL MCP invalid token rejected');

  const client = new Client({ name: 'phase11-manual-verification', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });

  await client.connect(transport);
  console.log('PASS MCP initialize with valid token');

  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name);
  console.log(
    names.includes('search_listings')
      ? `PASS MCP tools/list -> ${names.join(', ')}`
      : 'FAIL MCP tools/list missing search_listings',
  );

  const call = await client.callTool({
    name: 'search_listings',
    arguments: { page: 1, pageSize: 20 },
  });
  const callText = JSON.stringify(call);
  console.log(
    callText.includes('Phase 11 Manual MCP Verification Produce')
      ? 'PASS MCP tools/call search_listings returned the synthetic listing'
      : 'FAIL MCP tools/call search_listings did not return the synthetic listing',
  );

  await client.close();
}

const adminToken = await login('admin@freshbridge.example');
const donorToken = await login('donor@freshmart.example');
await createListing(donorToken);
const mcpToken = await issueMcpToken(adminToken);
await verifyMcp(mcpToken);
console.log('MCP manual verification complete.');
