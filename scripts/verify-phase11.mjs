import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = process.cwd();
const COMPOSE_FILE = path.join(root, 'infra', 'compose.yaml');
const ENV_FILE = path.join(root, 'infra', 'test-config.env');
const BASE_URL = process.env['BASE_URL'] ?? 'http://localhost';
const PASSWORD = 'FreshBridge!Demo2026';
const ADMIN_EMAIL = 'admin@freshbridge.example';
const NGO_USER_ID = '20000000-0000-4000-8000-000000000003';
const NGO_ORG_ID = '10000000-0000-4000-8000-000000000003';
const results = [];

function record(step, detail) {
  results.push({ step, detail });
  console.log(`PASS  ${step}${detail ? ` — ${detail}` : ''}`);
}

function assert(condition, step, detail) {
  if (!condition) {
    console.error(`FAIL  ${step}${detail ? ` — ${detail}` : ''}`);
    throw new Error(`Phase 11 verification failed: ${step}`);
  }
  record(step, detail);
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
    ...options,
  });
}

function compose(args, options = {}) {
  return run('docker', ['compose', '-p', 'freshbridge_phase11', '--env-file', ENV_FILE, '-f', COMPOSE_FILE, ...args], options);
}

function execIn(service, args, options = {}) {
  return run('docker', ['exec', containerId(service), ...args], options);
}

function containerId(service) {
  const id = compose(['ps', '-q', service], { stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (!id) {
    throw new Error(`Container not found for service: ${service}`);
  }
  return id;
}

function healthStatus(service) {
  const id = containerId(service);
  return run('docker', ['inspect', '--format', '{{.State.Health.Status}}', id]).trim();
}

async function waitForHealthy(services, timeoutMs = 120_000) {
  const startedAt = Date.now();
  const pending = new Set(services);

  while (pending.size > 0) {
    for (const service of [...pending]) {
      if (healthStatus(service) === 'healthy') {
        pending.delete(service);
      }
    }

    if (pending.size === 0) {
      break;
    }

    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for services to become healthy: ${[...pending].join(', ')}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function fetchText(pathname, init = {}) {
  const res = await fetch(`${BASE_URL}${pathname}`, init);
  const text = await res.text();
  return { status: res.status, text };
}

async function fetchJson(pathname, init = {}) {
  const res = await fetch(`${BASE_URL}${pathname}`, init);
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

async function login(email) {
  const res = await fetchJson('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert(res.status === 200 && res.body?.accessToken, `login ${email}`, 'JWT issued');
  return res.body.accessToken;
}

async function createPublishedListing(donorToken) {
  const catalog = await fetchJson('/api/v1/catalog/categories', {
    headers: { authorization: `Bearer ${donorToken}` },
  });
  assert(catalog.status === 200, 'catalog categories', `${catalog.body?.categories?.length ?? 0} categories`);

  const areas = await fetchJson('/api/v1/catalog/service-areas', {
    headers: { authorization: `Bearer ${donorToken}` },
  });
  assert(areas.status === 200, 'catalog service areas', `${areas.body?.serviceAreas?.length ?? 0} areas`);

  const produce = catalog.body.categories.find((category) => category.code === 'PRODUCE');
  const central = areas.body.serviceAreas.find((area) => area.code === 'AREA-CENTRAL');
  assert(Boolean(produce && central), 'synthetic catalog data', 'PRODUCE and AREA-CENTRAL available');

  const now = Date.now();
  const created = await fetchJson('/api/v1/listings', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${donorToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      categoryId: produce.id,
      serviceAreaId: central.id,
      title: 'Phase 11 Clean Deployment Produce',
      description: 'Synthetic listing created by the Phase 11 runtime verifier',
      storageType: 'AMBIENT',
      unit: 'KG',
      totalQuantity: 100,
      availableQuantity: 100,
      pickupWindowStart: new Date(now + 30 * 60_000).toISOString(),
      pickupWindowEnd: new Date(now + 3 * 60 * 60_000).toISOString(),
      expiresAt: new Date(now + 12 * 60 * 60_000).toISOString(),
      pickupInstructionsPrivate: 'Phase 11 synthetic pickup instructions',
    }),
  });
  assert(created.status === 201 && created.body?.id, 'create synthetic listing', 'HTTP 201');

  const published = await fetchJson(`/api/v1/listings/${created.body.id}/publish`, {
    method: 'POST',
    headers: { authorization: `Bearer ${donorToken}` },
  });
  assert(published.status === 200, 'publish synthetic listing', `listing ${created.body.id}`);
  return created.body.id;
}

async function verifyNginxAndApi() {
  const home = await fetchText('/');
  assert(home.status === 200 && /<html/i.test(home.text), 'frontend index through Nginx', `HTTP ${home.status}`);

  const assetMatch = home.text.match(/(?:src|href)="([^"]+\.js)"/);
  assert(Boolean(assetMatch), 'frontend asset reference', assetMatch?.[1] ?? 'missing');
  if (assetMatch) {
    const assetPath = assetMatch[1].startsWith('http') ? new URL(assetMatch[1]).pathname : assetMatch[1];
    const asset = await fetchText(assetPath);
    assert(asset.status === 200, 'frontend static asset through Nginx', assetPath);
  }

  const nginxHealth = await fetchText('/nginx-health');
  assert(nginxHealth.status === 200, 'Nginx health endpoint', 'HTTP 200');

  const apiLive = await fetchJson('/health/live');
  assert(apiLive.status === 200 && apiLive.body?.status === 'ok', 'API liveness through Nginx', 'HTTP 200 ok');

  const apiReady = await fetchJson('/health/ready');
  assert(
    apiReady.status === 200 &&
      apiReady.body?.status === 'ok' &&
      apiReady.body?.checks?.database === 'up',
    'API readiness through Nginx',
    'HTTP 200 database up',
  );

  const apiV1Ready = await fetchJson('/api/v1/health/ready');
  assert(apiV1Ready.status === 200 && apiV1Ready.body?.status === 'ok', 'API v1 readiness through Nginx', 'HTTP 200');
}

async function verifyNonRoot() {
  for (const service of ['api', 'mcp']) {
    const idOutput = execIn(service, ['id']);
    const uidMatch = /uid=(\d+)/.exec(idOutput);
    assert(
      Boolean(uidMatch && Number(uidMatch[1]) !== 0),
      `${service} runs as non-root`,
      `uid=${uidMatch?.[1] ?? 'unknown'}`,
    );
  }
}

async function verifyReadOnlyFilesystem() {
  for (const service of ['api', 'mcp']) {
    let writeFailed = false;
    try {
      execIn(service, ['sh', '-c', 'touch /app/phase11-should-fail']);
    } catch {
      writeFailed = true;
    }
    assert(writeFailed, `${service} root filesystem is read-only`, 'write to /app rejected');

    execIn(service, ['sh', '-c', 'touch /tmp/phase11-ok && rm /tmp/phase11-ok']);
    record(`${service} writable tmpfs path`, '/tmp write succeeded');
  }
}

async function verifyRestartPolicy(service) {
  const id = containerId(service);
  const restartPolicy = run('docker', ['inspect', '--format', '{{.HostConfig.RestartPolicy.Name}}', id]).trim();
  assert(
    restartPolicy === 'unless-stopped' || restartPolicy === 'always',
    `${service} restart policy configured`,
    restartPolicy,
  );

  const currentHealth = healthStatus(service);
  assert(currentHealth === 'healthy', `${service} healthy`, 'health check passed');
}

async function verifyPostgresPersistence() {
  const volumeName = 'freshbridge_phase11_pgdata';
  const volumeInspect = run('docker', ['volume', 'inspect', volumeName]);
  assert(
    volumeInspect.includes(volumeName),
    'PostgreSQL data volume exists',
    volumeName,
  );

  const dbHealth = healthStatus('db');
  assert(dbHealth === 'healthy', 'PostgreSQL container healthy', dbHealth);

  const seedCount = execIn('db', [
    'psql',
    '-U',
    'freshbridge',
    '-d',
    'freshbridge_phase11_test',
    '-t',
    '-A',
    '-c',
    'SELECT COUNT(*) FROM users;',
  ]).trim();
  assert(Number(seedCount) > 0, 'PostgreSQL seeded data present', `${seedCount} users`);
}

async function issueMcpToken(adminToken) {
  const res = await fetchJson('/api/v1/mcp/tokens', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      userId: NGO_USER_ID,
      organizationId: NGO_ORG_ID,
      scopes: ['listings:read'],
      label: 'Phase 11 clean deployment verifier',
      ttlSeconds: 900,
    }),
  });

  assert(res.status === 201 && res.body?.token, 'issue Phase 11 MCP token', 'HTTP 201');
  return res.body.token;
}

async function verifyMcp(token) {
  const initializePayload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'phase11-verifier', version: '1.0.0' },
    },
  });

  const missingToken = await fetchText('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: initializePayload,
  });
  assert(missingToken.status === 401, 'MCP missing token rejected', 'HTTP 401');

  const invalidToken = await fetchText('/mcp', {
    method: 'POST',
    headers: {
      authorization: 'Bearer phase11-invalid-token',
      'content-type': 'application/json',
    },
    body: initializePayload,
  });
  assert(invalidToken.status === 401, 'MCP invalid token rejected', 'HTTP 401');

  const client = new Client({
    name: 'phase11-verifier',
    version: '1.0.0',
  });

  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/mcp`), {
    requestInit: {
      headers: {
        authorization: `Bearer ${token}`,
      },
    },
  });

  await client.connect(transport);
  record('MCP initialize with valid token', 'official MCP client connected through Nginx');

  const tools = await client.listTools();
  const toolNames = tools.tools.map((tool) => tool.name);
  assert(toolNames.includes('search_listings'), 'MCP tools/list through Nginx', `${toolNames.length} tools`);

  const call = await client.callTool({
    name: 'search_listings',
    arguments: { page: 1, pageSize: 20 },
  });

  const callText = JSON.stringify(call);
  assert(
    callText.includes('Phase 11 Clean Deployment Produce'),
    'MCP tools/call search_listings through Nginx',
    'synthetic listing returned',
  );

  await client.close();
}

async function main() {
  await waitForHealthy(['db', 'api', 'mcp', 'nginx']);
  record('all services healthy', 'db, api, mcp, nginx');

  await verifyNginxAndApi();
  await verifyNonRoot();
  await verifyReadOnlyFilesystem();
  await verifyRestartPolicy('api');
  await verifyRestartPolicy('mcp');
  await verifyPostgresPersistence();

  const adminToken = await login(ADMIN_EMAIL);
  const donorToken = await login('donor@freshmart.example');
  await createPublishedListing(donorToken);

  const mcpToken = await issueMcpToken(adminToken);
  await verifyMcp(mcpToken);

  console.log(`\nPhase 11 verification passed: ${results.length}/${results.length} checks.`);
}

main().catch((error) => {
  console.error(`\nPhase 11 verification failed after ${results.length} recorded checks.`);
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});


