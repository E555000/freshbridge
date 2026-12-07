import { expect, test } from '@playwright/test';

const donorEmail = 'donor@freshmart.example';
const ngoEmail = 'ngo@hopekitchen.example';
const password = 'FreshBridge!Demo2026';

async function login(page, email) {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  if (email === ngoEmail) {
    await expect(page.getByRole('heading', { name: 'Deterministic Ranked Matches' })).toBeVisible();
  } else {
    await expect(page.getByRole('heading', { name: 'Your Donor Listings' })).toBeVisible();
  }
  await page.waitForLoadState('networkidle');
}

async function logout(page) {
  await page.getByRole('button', { name: 'Sign Out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to FreshBridge' })).toBeVisible();
}

test('donor creates and publishes a listing', async ({ page }) => {
  await login(page, donorEmail);

  const title = `E2E Listing ${Date.now()}`;
  await page.getByLabel('Category').selectOption({ label: 'Fresh Produce (AMBIENT)' });
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Quantity').fill('10');
  await page.getByRole('button', { name: 'Save Draft Listing' }).click();

  const listing = page.locator('li', { hasText: title });
  await expect(listing).toBeVisible();

  await listing.getByRole('button', { name: 'Publish Listing' }).click();
  await expect(listing.getByText('PUBLISHED')).toBeVisible();

  await logout(page);
  await expect(page.locator('li', { hasText: title })).toHaveCount(0);
});

test('NGO signs in and sees deterministic matches', async ({ page }) => {
  await login(page, ngoEmail);
  await expect(page.getByRole('heading', { name: 'Deterministic Ranked Matches' })).toBeVisible();
  await logout(page);
});

test('session refresh after reload keeps tokens out of persistent storage', async ({ page }) => {
  await login(page, donorEmail);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your Donor Listings' })).toBeVisible();

  const localStorageLength = await page.evaluate(() => window.localStorage.length);
  const sessionStorageLength = await page.evaluate(() => window.sessionStorage.length);
  expect(localStorageLength).toBe(0);
  expect(sessionStorageLength).toBe(0);
  await logout(page);
});

test('full donor and NGO reservation workflow', async ({ page, request }) => {
  const title = `E2E Workflow ${Date.now()}`;

  await login(page, donorEmail);
  await page.getByLabel('Category').selectOption({ label: 'Fresh Produce (AMBIENT)' });
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Quantity').fill('20');
  await page.getByRole('button', { name: 'Save Draft Listing' }).click();

  const donorListing = page.locator('li', { hasText: title });
  await expect(donorListing).toBeVisible();
  await donorListing.getByRole('button', { name: 'Publish Listing' }).click();
  await expect(donorListing.getByText('PUBLISHED')).toBeVisible();
  await logout(page);

  const ngoLoginRes = await request.post('/api/v1/auth/login', {
    data: { email: ngoEmail, password },
  });
  const ngoLogin = await ngoLoginRes.json();
  const catalogRes = await request.get('/api/v1/catalog/categories', {
    headers: { authorization: `Bearer ${ngoLogin.accessToken}` },
  });
  const catalog = await catalogRes.json();
  const produce = catalog.categories.find((category) => category.code === 'PRODUCE');
  await request.put('/api/v1/organizations/me/capabilities', {
    headers: { authorization: `Bearer ${ngoLogin.accessToken}` },
    data: {
      supportsAmbient: true,
      supportsChilled: true,
      supportsFrozen: false,
      pickupWindowStart: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
      pickupWindowEnd: new Date(Date.now() + 12 * 60 * 60_000).toISOString(),
      capacities: [{ categoryId: produce.id, unit: 'KG', maxCapacity: 100 }],
    },
  });

  const matchesRes = await request.get('/api/v1/matches', {
    headers: { authorization: `Bearer ${ngoLogin.accessToken}` },
  });
  const matches = await matchesRes.json();
  const match = matches.matches.find((candidate) => candidate.listingTitle === title);
  expect(match).toBeTruthy();

  const reservationRes = await request.post('/api/v1/reservations', {
    headers: {
      authorization: `Bearer ${ngoLogin.accessToken}`,
      'idempotency-key': `e2e-${Date.now()}`,
    },
    data: {
      listingId: match.listingId,
      unit: 'KG',
      requestedQuantity: 20,
    },
  });
  const reservation = await reservationRes.json();
  expect(reservationRes.status()).toBe(201);

  const donorLoginRes = await request.post('/api/v1/auth/login', {
    data: { email: donorEmail, password },
  });
  const donorLogin = await donorLoginRes.json();
  const approvalRes = await request.post(`/api/v1/reservations/${reservation.id}/decision`, {
    headers: { authorization: `Bearer ${donorLogin.accessToken}` },
    data: { decision: 'APPROVED' },
  });
  expect(approvalRes.status()).toBe(200);

  const handoverRes = await request.post(`/api/v1/reservations/${reservation.id}/handover`, {
    headers: { authorization: `Bearer ${donorLogin.accessToken}` },
    data: { handoverQuantity: 20 },
  });
  expect(handoverRes.status()).toBe(201);

  const receiptRes = await request.post(`/api/v1/reservations/${reservation.id}/receipt`, {
    headers: { authorization: `Bearer ${ngoLogin.accessToken}` },
    data: { receivedQuantity: 20 },
  });
  const receipt = await receiptRes.json();
  expect(receiptRes.status()).toBe(201);
  expect(receipt.reservationStatus).toBe('COMPLETED');
});
