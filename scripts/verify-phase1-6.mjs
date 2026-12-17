#!/usr/bin/env node
/**
 * Live verification workflow for FreshBridge Phases 1-6.
 *
 * Prerequisites:
 *   docker compose -f infra/compose.yaml up --build -d
 *   npm run db:migrate
 *   npm run db:seed
 *
 * The script uses only synthetic seed accounts and never prints tokens.
 */

const BASE_URL = process.env['BASE_URL'] ?? 'http://localhost';
const PASSWORD = process.env['DEMO_PASSWORD'] ?? 'FreshBridge!Demo2026';
const results = [];

function record(step, detail) {
  results.push({ step, detail });
  console.log(`PASS  ${step}${detail ? ` — ${detail}` : ''}`);
}

function assert(condition, step, detail) {
  if (!condition) {
    console.error(`FAIL  ${step}${detail ? ` — ${detail}` : ''}`);
    throw new Error(`Verification failed: ${step}`);
  }
  record(step, detail);
}

async function api(method, path, { token, body, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  if (token) requestHeaders.authorization = `Bearer ${token}`;

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let parsed = null;
  const text = await res.text();
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
  }
  const setCookie =
    typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return { status: res.status, body: parsed, setCookie };
}

async function login(email) {
  const res = await api('POST', '/api/v1/auth/login', {
    body: { email, password: PASSWORD },
  });
  assert(res.status === 200, `login ${email}`, `HTTP ${res.status}`);
  return { ...res.body, cookies: res.setCookie };
}

async function main() {
  const health = await api('GET', '/health/ready');
  assert(health.status === 200, 'health readiness', 'API and database are reachable');

  const unauthenticated = await api('GET', '/api/v1/auth/me');
  assert(unauthenticated.status === 401, 'protected route rejects missing JWT', 'HTTP 401');

  const donor = await login('donor@freshmart.example');
  const unverified = await login('unverified@bakery.example');
  const ngo = await login('ngo@hopekitchen.example');

  const initialNgoImpact = await api('GET', '/api/v1/reports/impact', {
    token: ngo.accessToken,
  });
  assert(initialNgoImpact.status === 200, 'initial NGO impact summary', 'HTTP 200');
  const initialConfirmedKg = initialNgoImpact.body.confirmedKg;
  const initialDisputedCount = initialNgoImpact.body.disputedReservations;

  const catalog = await api('GET', '/api/v1/catalog/categories', {
    token: donor.accessToken,
  });
  assert(catalog.status === 200, 'catalog categories', `${catalog.body?.categories?.length ?? 0} categories`);
  const produce = catalog.body.categories.find((category) => category.code === 'PRODUCE');
  const excluded = catalog.body.categories.find((category) => category.code === 'EXCLUDED_RAW_POULTRY');
  assert(Boolean(produce && excluded), 'seed categories', 'PRODUCE and excluded category found');

  const areas = await api('GET', '/api/v1/catalog/service-areas', {
    token: donor.accessToken,
  });
  assert(areas.status === 200, 'catalog service areas', `${areas.body?.serviceAreas?.length ?? 0} areas`);

  const now = Date.now();
  const capabilities = await api('PUT', '/api/v1/organizations/me/capabilities', {
    token: ngo.accessToken,
    body: {
      supportsAmbient: true,
      supportsChilled: true,
      supportsFrozen: false,
      pickupWindowStart: new Date(now - 2 * 60 * 60_000).toISOString(),
      pickupWindowEnd: new Date(now + 12 * 60 * 60_000).toISOString(),
      capacities: [{ categoryId: produce.id, unit: 'KG', maxCapacity: 100 }],
    },
  });
  assert(
    capabilities.status === 200 && capabilities.body?.pickupWindowEnd !== undefined,
    'NGO capabilities refreshed for live test window',
    'HTTP 200',
  );

  const createPayload = {
    categoryId: produce.id,
    title: `Live Verification Listing ${new Date(now).toISOString()}`,
    description: 'Synthetic live verification listing',
    storageType: 'AMBIENT',
    unit: 'KG',
    totalQuantity: 20,
    pickupWindowStart: new Date(now + 60 * 60_000).toISOString(),
    pickupWindowEnd: new Date(now + 4 * 60 * 60_000).toISOString(),
    expiresAt: new Date(now + 6 * 60 * 60_000).toISOString(),
    pickupInstructionsPrivate: 'Live verification private dock instructions',
  };

  const prohibitedCreate = await api('POST', '/api/v1/listings', {
    token: donor.accessToken,
    body: { ...createPayload, categoryId: excluded.id, storageType: 'CHILLED' },
  });
  assert(
    prohibitedCreate.status === 422 && prohibitedCreate.body?.error?.code === 'CATEGORY_NOT_PERMITTED',
    'prohibited category rejected',
    'HTTP 422 CATEGORY_NOT_PERMITTED',
  );

  const unverifiedListing = await api('POST', '/api/v1/listings', {
    token: unverified.accessToken,
    body: createPayload,
  });
  assert(unverifiedListing.status === 201, 'unverified donor can draft listing', 'HTTP 201');

  const unverifiedPublish = await api('POST', `/api/v1/listings/${unverifiedListing.body.id}/publish`, {
    token: unverified.accessToken,
  });
  assert(
    unverifiedPublish.status === 403 && unverifiedPublish.body?.error?.code === 'ORG_NOT_VERIFIED',
    'unverified donor cannot publish',
    'HTTP 403 ORG_NOT_VERIFIED',
  );

  const created = await api('POST', '/api/v1/listings', {
    token: donor.accessToken,
    body: createPayload,
  });
  assert(created.status === 201, 'verified donor creates draft', 'HTTP 201');

  const published = await api('POST', `/api/v1/listings/${created.body.id}/publish`, {
    token: donor.accessToken,
  });
  assert(
    published.status === 200 && published.body.status === 'PUBLISHED',
    'verified donor publishes listing',
    'HTTP 200',
  );

  const ngoDetail = await api('GET', `/api/v1/listings/${created.body.id}`, {
    token: ngo.accessToken,
  });
  assert(
    ngoDetail.status === 200 && ngoDetail.body.pickupInstructionsPrivate === undefined,
    'private pickup instructions hidden from NGO listing detail',
    'field absent',
  );

  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
  const mediaUpload = await api('POST', '/api/v1/media/upload', {
    token: donor.accessToken,
    body: {
      listingId: created.body.id,
      filename: 'live-verification.png',
      mimeType: 'image/png',
      contentBase64: pngBytes.toString('base64'),
      displayOrder: 0,
    },
  });
  assert(
    mediaUpload.status === 201 && mediaUpload.body.currentVersionId,
    'donor uploads synthetic media object',
    'HTTP 201',
  );

  const mediaReplacementBytes = Buffer.concat([pngBytes, Buffer.from([0x01, 0x02])]);
  const mediaReplacement = await api('PUT', `/api/v1/media/${mediaUpload.body.id}`, {
    token: donor.accessToken,
    body: {
      mimeType: 'image/png',
      contentBase64: mediaReplacementBytes.toString('base64'),
    },
  });
  assert(
    mediaReplacement.status === 200 &&
      mediaReplacement.body.currentVersionId !== mediaUpload.body.currentVersionId,
    'media replacement creates a second version',
    'HTTP 200',
  );

  const mediaVersions = await api('GET', `/api/v1/media/${mediaUpload.body.id}/versions`, {
    token: donor.accessToken,
  });
  assert(
    mediaVersions.status === 200 && mediaVersions.body.versions.length >= 2,
    'media version history is available',
    `${mediaVersions.body?.versions?.length ?? 0} versions`,
  );

  const previousMediaVersionId = mediaVersions.body.versions[1].versionId;
  const previousMediaDownload = await fetch(
    `${BASE_URL}/api/v1/media/${mediaUpload.body.id}/download?versionId=${encodeURIComponent(previousMediaVersionId)}`,
    { headers: { authorization: `Bearer ${donor.accessToken}` } },
  );
  const previousMediaBody = Buffer.from(await previousMediaDownload.arrayBuffer());
  assert(
    previousMediaDownload.status === 200 && previousMediaBody.equals(pngBytes),
    'prior media version can be retrieved',
    'HTTP 200',
  );

  const mediaPresigned = await api('GET', `/api/v1/media/${mediaUpload.body.id}/presigned-url`, {
    token: donor.accessToken,
  });
  assert(
    mediaPresigned.status === 200 && mediaPresigned.body.expiresIn === 120,
    'media presigned URL is short-lived',
    'HTTP 200',
  );

  const matches = await api('GET', '/api/v1/matches', { token: ngo.accessToken });
  assert(matches.status === 200, 'NGO deterministic matches', `${matches.body?.matches?.length ?? 0} eligible listings`);
  const match = matches.body.matches.find((candidate) => candidate.listingId === created.body.id);
  assert(Boolean(match), 'created listing is eligible for NGO', `score ${match?.totalScore ?? 'n/a'}`);

  const idempotencyKey = `live-verify-${now}`;
  const reservation = await api('POST', '/api/v1/reservations', {
    token: ngo.accessToken,
    headers: { 'idempotency-key': idempotencyKey },
    body: { listingId: created.body.id, unit: 'KG', requestedQuantity: 12 },
  });
  assert(
    reservation.status === 201 && reservation.body.status === 'PENDING_DONOR_DECISION',
    'NGO creates quantity hold',
    'HTTP 201 PENDING_DONOR_DECISION',
  );

  const [replay1, replay2] = await Promise.all([
    api('POST', '/api/v1/reservations', {
      token: ngo.accessToken,
      headers: { 'idempotency-key': idempotencyKey },
      body: { listingId: created.body.id, unit: 'KG', requestedQuantity: 12 },
    }),
    api('POST', '/api/v1/reservations', {
      token: ngo.accessToken,
      headers: { 'idempotency-key': idempotencyKey },
      body: { listingId: created.body.id, unit: 'KG', requestedQuantity: 12 },
    }),
  ]);
  const replayStatuses = [replay1.status, replay2.status].sort();
  assert(
    JSON.stringify(replayStatuses) === JSON.stringify([200, 200]) &&
      replay1.body.id === replay2.body.id &&
      replay1.body.id === reservation.body.id,
    'concurrent same-key requests replay one reservation',
    `HTTP ${replay1.status} + HTTP ${replay2.status}`,
  );

  const donorReservations = await api('GET', '/api/v1/reservations', {
    token: donor.accessToken,
  });
  const donorReservation = donorReservations.body.reservations.find(
    (item) => item.id === reservation.body.id,
  );
  assert(Boolean(donorReservation), 'donor sees pending request', 'reservation visible to donor');

  const ngoDecision = await api('POST', `/api/v1/reservations/${reservation.body.id}/decision`, {
    token: ngo.accessToken,
    body: { decision: 'APPROVED' },
  });
  assert(
    ngoDecision.status === 403 && ngoDecision.body?.error?.code === 'DONOR_DECISION_ONLY',
    'NGO cannot approve its own request',
    'HTTP 403 DONOR_DECISION_ONLY',
  );

  const approved = await api('POST', `/api/v1/reservations/${reservation.body.id}/decision`, {
    token: donor.accessToken,
    body: { decision: 'APPROVED', decisionNote: 'Approved by live verification' },
  });
  assert(
    approved.status === 200 && approved.body.status === 'APPROVED',
    'donor approves request',
    'HTTP 200 APPROVED',
  );

  const ngoAfterApproval = await api('GET', '/api/v1/reservations', { token: ngo.accessToken });
  const approvedView = ngoAfterApproval.body.reservations.find(
    (item) => item.id === reservation.body.id,
  );
  assert(
    approvedView?.pickupInstructionsPrivate === 'Live verification private dock instructions',
    'approval reveals private pickup instructions to recipient',
    'field present',
  );

  const earlyReceipt = await api('POST', `/api/v1/reservations/${reservation.body.id}/receipt`, {
    token: ngo.accessToken,
    body: { receivedQuantity: 12 },
  });
  assert(
    earlyReceipt.status === 409 && earlyReceipt.body?.error?.code === 'HANDOVER_NOT_CONFIRMED',
    'recipient receipt rejected before donor handover',
    'HTTP 409 HANDOVER_NOT_CONFIRMED',
  );

  const handover = await api('POST', `/api/v1/reservations/${reservation.body.id}/handover`, {
    token: donor.accessToken,
    body: { handoverQuantity: 12, notes: 'Twelve synthetic kilograms loaded' },
  });
  assert(
    handover.status === 201 && handover.body.handoverQuantity === 12,
    'donor confirms handover',
    'HTTP 201',
  );

  const duplicateHandover = await api('POST', `/api/v1/reservations/${reservation.body.id}/handover`, {
    token: donor.accessToken,
    body: { handoverQuantity: 12 },
  });
  assert(
    duplicateHandover.status === 409 && duplicateHandover.body?.error?.code === 'DUPLICATE_HANDOVER',
    'duplicate handover rejected',
    'HTTP 409 DUPLICATE_HANDOVER',
  );

  const receipt = await api('POST', `/api/v1/reservations/${reservation.body.id}/receipt`, {
    token: ngo.accessToken,
    body: { receivedQuantity: 10.5, notes: '1.5 KG damaged during transport' },
  });
  assert(
    receipt.status === 201 &&
      receipt.body.reservationStatus === 'DISPUTED' &&
      receipt.body.unreceivedRemainder === 1.5,
    'recipient receipt discrepancy retained without release',
    'HTTP 201 DISPUTED',
  );

  const ngoImpact = await api('GET', '/api/v1/reports/impact', { token: ngo.accessToken });
  const confirmedKgDelta = Number((ngoImpact.body.confirmedKg - initialConfirmedKg).toFixed(3));
  const disputedDelta = ngoImpact.body.disputedReservations - initialDisputedCount;
  assert(
    ngoImpact.status === 200 && confirmedKgDelta === 10.5 && disputedDelta >= 1,
    'impact uses recipient-confirmed quantity',
    `confirmedKgDelta=${confirmedKgDelta}`,
  );

  const ngoAudit = await api('GET', '/api/v1/audit/events', { token: ngo.accessToken });
  const eventTypes = (ngoAudit.body?.events ?? []).map((event) => event.eventType);
  assert(
    ngoAudit.status === 200 &&
      eventTypes.includes('RESERVATION_REQUESTED') &&
      eventTypes.includes('RECEIPT_DISPUTED'),
    'organization audit trail contains workflow events',
    `${eventTypes.length} events`,
  );

  const refreshCookie = unverified.cookies.find((cookie) =>
    cookie.startsWith('fb.refresh=') || cookie.startsWith('__Host-fb.refresh='),
  );
  const csrfCookie = unverified.cookies.find((cookie) =>
    cookie.startsWith('fb.csrf=') || cookie.startsWith('__Host-fb.csrf='),
  );
  assert(Boolean(refreshCookie && csrfCookie), 'login sets refresh and CSRF cookies', 'HttpOnly refresh cookie present');

  const cookiePair = (cookie) => cookie.split(';')[0];
  const csrfValue = cookiePair(csrfCookie).split('=').slice(1).join('=');
  const refreshHeaders = {
    'content-type': 'application/json',
    cookie: `${cookiePair(refreshCookie)}; ${cookiePair(csrfCookie)}`,
    'x-csrf-token': csrfValue,
  };

  const firstRefresh = await fetch(`${BASE_URL}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: refreshHeaders,
  });
  assert(firstRefresh.status === 200, 'refresh rotation succeeds once', `HTTP ${firstRefresh.status}`);

  const replayedRefresh = await fetch(`${BASE_URL}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: refreshHeaders,
  });
  const replayBody = await replayedRefresh.json().catch(() => null);
  assert(
    replayedRefresh.status === 401 && replayBody?.error?.code === 'REFRESH_TOKEN_REUSE',
    'refresh-token reuse revokes session',
    'HTTP 401 REFRESH_TOKEN_REUSE',
  );

  const revokedSession = await api('GET', '/api/v1/auth/me', {
    token: unverified.accessToken,
  });
  assert(
    revokedSession.status === 401,
    'revoked session invalidates previously issued access JWT',
    'HTTP 401',
  );

  const donorRefreshCookie = donor.cookies.find((cookie) =>
    cookie.startsWith('fb.refresh=') || cookie.startsWith('__Host-fb.refresh='),
  );
  const donorCsrfCookie = donor.cookies.find((cookie) =>
    cookie.startsWith('fb.csrf=') || cookie.startsWith('__Host-fb.csrf='),
  );
  const donorLogout = await fetch(`${BASE_URL}/api/v1/auth/logout`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${donor.accessToken}`,
      cookie: `${cookiePair(donorRefreshCookie)}; ${cookiePair(donorCsrfCookie)}`,
      'x-csrf-token': cookiePair(donorCsrfCookie).split('=').slice(1).join('='),
    },
  });
  assert(donorLogout.status === 204, 'authenticated logout revokes session', `HTTP ${donorLogout.status}`);

  console.log(
    `\nLive verification passed: ${results.length}/${results.length} checks.`,
  );
}

main().catch((error) => {
  console.error(`\nLive verification failed after ${results.length} recorded checks.`);
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
