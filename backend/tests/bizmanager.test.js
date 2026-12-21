const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Point tests to an isolated temporary DB file so real store data is never modified
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bizmanager-test-'));
process.env.BIZMANAGER_DB_PATH = path.join(tempDir, 'db.json');
process.env.DISABLE_MYSQL = 'true';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_suite_jwt_secret_key_for_bizmanager_ci_32chars_min';
process.env.PAYMENT_WEBHOOK_SECRET = 'test_suite_webhook_secret_key_for_bizmanager_ci_32chars';

const app = require('../server');
// Keep test suite isolated from developer .env Razorpay/demo overrides
delete process.env.RAZORPAY_KEY_ID;
delete process.env.RAZORPAY_KEY_SECRET;
delete process.env.RAZORPAY_WEBHOOK_SECRET;
delete process.env.ENABLE_DEMO_CHECKOUT;
const db = require('../db');
const { validateSecret } = require('../config/secrets');

let server;
let baseUrl;

async function req(method, urlPath, body, token, extraHeaders = {}) {
  const rawBody = body === undefined || body === null ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders
    },
    body: rawBody
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}/api`;
      resolve();
    });
  });
});

test.after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Security: weak or placeholder JWT secrets are rejected', () => {
  assert.throws(() => validateSecret('', 'JWT_SECRET'));
  assert.throws(() => validateSecret('dev_secret', 'JWT_SECRET'));
  assert.throws(() => validateSecret('change_this_to_a_long_random_secret', 'JWT_SECRET'));
  assert.throws(() => validateSecret('short_key_123', 'JWT_SECRET'));
  assert.equal(validateSecret(process.env.JWT_SECRET, 'JWT_SECRET'), process.env.JWT_SECRET);
});

test('Health check returns 200 OK', async () => {
  const res = await req('GET', '/health');
  assert.equal(res.status, 200);
  assert.equal(res.data.status, 'ok');
});

test('Multi-tenant isolation, RBAC roles, and staff deactivation', async () => {
  const bizA = await req('POST', '/auth/signup', {
    businessName: 'Alpha Electronics',
    ownerName: 'Alice Owner',
    email: 'alice@alpha.test',
    password: 'password123',
    mobile: '9800000001'
  });
  assert.equal(bizA.status, 201);
  assert.equal(bizA.data.role, 'OWNER');
  const ownerAToken = bizA.data.token;

  const bizB = await req('POST', '/auth/signup', {
    businessName: 'Beta Retail',
    ownerName: 'Bob Owner',
    email: 'bob@beta.test',
    password: 'password123',
    mobile: '9800000002'
  });
  assert.equal(bizB.status, 201);
  const ownerBToken = bizB.data.token;

  // Tenant A creates a product & customer
  const prodA = await req(
    'POST',
    '/products',
    { name: 'Alpha Monitor', costPrice: 4000, price: 7500, quantity: 10 },
    ownerAToken
  );
  assert.equal(prodA.status, 201);

  // Tenant B must not see or fetch Tenant A's product
  const listB = await req('GET', '/products', null, ownerBToken);
  assert.equal(listB.status, 200);
  assert.equal(listB.data.length, 0);
  const getAFromB = await req('GET', `/products/${prodA.data.id}`, null, ownerBToken);
  assert.equal(getAFromB.status, 404);

  // Owner A creates Manager and Cashier
  const mgrCreate = await req(
    'POST',
    '/staff',
    { name: 'Sam Manager', email: 'sam@alpha.test', password: 'password123', role: 'MANAGER' },
    ownerAToken
  );
  assert.equal(mgrCreate.status, 201);

  const cashCreate = await req(
    'POST',
    '/staff',
    { name: 'Tina Cashier', email: 'tina@alpha.test', password: 'password123', role: 'CASHIER' },
    ownerAToken
  );
  assert.equal(cashCreate.status, 201);
  const cashierId = cashCreate.data.id;

  const cashLogin = await req('POST', '/auth/login', {
    email: 'tina@alpha.test',
    password: 'password123'
  });
  assert.equal(cashLogin.status, 200);
  assert.equal(cashLogin.data.role, 'CASHIER');
  const cashierToken = cashLogin.data.token;

  // Cashier sees products without costPrice and gets 403 on restricted endpoints
  const cashProds = await req('GET', '/products', null, cashierToken);
  assert.equal(cashProds.status, 200);
  assert.equal(cashProds.data[0].costPrice, undefined);
  assert.equal((await req('POST', '/products', { name: 'Blocked', price: 10, quantity: 1 }, cashierToken)).status, 403);
  assert.equal((await req('GET', '/reports/pnl', null, cashierToken)).status, 403);
  assert.equal((await req('GET', '/expenses', null, cashierToken)).status, 403);
  assert.equal((await req('GET', '/suppliers', null, cashierToken)).status, 403);
  assert.equal((await req('GET', '/copilot/forecast', null, cashierToken)).status, 403);
  assert.equal((await req('PUT', '/business/profile', { businessName: 'Hijacked' }, cashierToken)).status, 403);

  // Manager can access reports & copilot, but not owner-only profile edits
  const mgrLogin = await req('POST', '/auth/login', { email: 'sam@alpha.test', password: 'password123' });
  const mgrToken = mgrLogin.data.token;
  assert.equal((await req('GET', '/reports/pnl', null, mgrToken)).status, 200);
  assert.equal((await req('GET', '/copilot/forecast', null, mgrToken)).status, 200);
  assert.equal((await req('PUT', '/business/profile', { businessName: 'Hijacked' }, mgrToken)).status, 403);

  // Deactivating Cashier immediately invalidates active JWT
  assert.equal((await req('PATCH', `/staff/${cashierId}`, { active: false }, ownerAToken)).status, 200);
  assert.equal((await req('GET', '/products', null, cashierToken)).status, 403);
  assert.equal((await req('POST', '/auth/login', { email: 'tina@alpha.test', password: 'password123' })).status, 403);
});

test('Inventory expiry alerts, POS stock validation, Sales Returns & P&L', async () => {
  const signup = await req('POST', '/auth/signup', {
    businessName: 'Gamma Pharmacy',
    email: 'gamma@test.local',
    password: 'password123',
    mobile: '9800000003'
  });
  const token = signup.data.token;

  const soonDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const expiredDate = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);

  const p1 = await req(
    'POST',
    '/products',
    {
      name: 'Thermal Paste',
      costPrice: 200,
      price: 500,
      quantity: 5,
      batchNo: 'LOT-07',
      expiryDate: soonDate
    },
    token
  );
  assert.equal(p1.status, 201);
  assert.equal(p1.data.batchNo, 'LOT-07');

  const p2 = await req(
    'POST',
    '/products',
    { name: 'Old Adhesive', costPrice: 50, price: 100, quantity: 2, batchNo: 'LOT-OLD', expiryDate: expiredDate },
    token
  );
  assert.equal(p2.status, 201);

  const exp = await req('GET', '/products/expiring?days=30', null, token);
  assert.equal(exp.status, 200);
  assert.equal(exp.data.length, 2);
  assert.equal(exp.data[0].expiryStatus, 'EXPIRED');
  assert.equal(exp.data[1].expiryStatus, 'EXPIRING_SOON');

  // Block overselling when quantity > stock
  const oversell = await req(
    'POST',
    '/sales/invoice',
    {
      items: [{ productId: p1.data.id, productName: 'Thermal Paste', quantity: 10, unitPrice: 500, total: 5000 }],
      grandTotal: 5000,
      amountPaid: 5000
    },
    token
  );
  assert.equal(oversell.status, 400);

  // Valid sale of 3 units (stock 5 -> 2)
  const sale = await req(
    'POST',
    '/sales/invoice',
    {
      items: [{ productId: p1.data.id, productName: 'Thermal Paste', quantity: 3, unitPrice: 500, total: 1500 }],
      grandTotal: 1500,
      amountPaid: 1500,
      paymentMethod: 'Cash'
    },
    token
  );
  assert.equal(sale.status, 201);
  assert.equal((await req('GET', `/products/${p1.data.id}`, null, token)).data.quantity, 2);

  // Partial return of 1 unit (stock 2 -> 3, net revenue 1000, net COGS 400)
  const ret1 = await req(
    'POST',
    `/sales/invoice/${sale.data.id}/return`,
    {
      items: [{ productId: p1.data.id, productName: 'Thermal Paste', quantity: 1 }],
      reason: 'Customer changed mind',
      refundMethod: 'Cash'
    },
    token
  );
  assert.equal(ret1.status, 200);
  assert.equal(ret1.data.invoice.status, 'PARTIAL_RETURN');
  assert.equal(ret1.data.invoice.returnedTotal, 500);
  assert.equal(ret1.data.invoice.amountPaid, 1000);
  assert.equal((await req('GET', `/products/${p1.data.id}`, null, token)).data.quantity, 3);

  // Over-return rejected
  const overRet = await req(
    'POST',
    `/sales/invoice/${sale.data.id}/return`,
    { items: [{ productId: p1.data.id, quantity: 3 }] },
    token
  );
  assert.equal(overRet.status, 400);

  // P&L reflects net revenue (1000) and net COGS (2 * 200 = 400) -> grossProfit 600
  const pnl = await req('GET', '/reports/pnl', null, token);
  assert.equal(pnl.data.totalSalesRevenue, 1000);
  assert.equal(pnl.data.totalCOGS, 400);
  assert.equal(pnl.data.grossProfit, 600);
});

test('Payment links, HMAC webhook verification, idempotency, and Copilot Q&A', async () => {
  const signup = await req('POST', '/auth/signup', {
    businessName: 'Delta Hub',
    email: 'delta@test.local',
    password: 'password123',
    mobile: '9800000004'
  });
  const token = signup.data.token;

  const prod = await req(
    'POST',
    '/products',
    { name: 'USB-C Dock', costPrice: 1200, price: 2500, quantity: 4, lowStockThreshold: 5 },
    token
  );

  // Partial bill: 2500 total, 500 paid, 2000 due
  const inv = await req(
    'POST',
    '/sales/invoice',
    {
      items: [{ productId: prod.data.id, productName: 'USB-C Dock', quantity: 1, unitPrice: 2500, total: 2500 }],
      grandTotal: 2500,
      amountPaid: 500,
      paymentMethod: 'UPI'
    },
    token
  );
  assert.equal(inv.status, 201);
  assert.equal(inv.data.status, 'PARTIAL');
  assert.equal(inv.data.balance, 2000);

  // Generate payment link for 2000 due
  const linkRes = await req('POST', '/payments/link', { invoiceId: inv.data.id }, token);
  assert.equal(linkRes.status, 201);
  const { linkToken } = linkRes.data;

  // Public view without auth
  const pubView = await req('GET', `/payments/public/${linkToken}`);
  assert.equal(pubView.status, 200);
  assert.equal(pubView.data.invoice.balance, 2000);

  // Invalid signature rejected with 401
  const badSig = await req(
    'POST',
    '/payments/webhook',
    JSON.stringify({ eventId: 'evt_bad_1', linkToken, invoiceId: inv.data.id, amount: 1000 }),
    null,
    { 'x-bizmanager-signature': 'invalid_hex_sig' }
  );
  assert.equal(badSig.status, 401);

  // Valid signed webhook settles 1000 -> balance 1000
  const payload = JSON.stringify({
    eventId: 'evt_valid_1',
    event: 'payment.captured',
    linkToken,
    invoiceId: inv.data.id,
    amount: 1000,
    method: 'UPI',
    gatewayRef: 'UTR123456'
  });
  const validSig = crypto.createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET).update(payload).digest('hex');

  const hook1 = await req('POST', '/payments/webhook', payload, null, { 'x-bizmanager-signature': validSig });
  assert.equal(hook1.status, 200);
  assert.equal(hook1.data.duplicate, false);
  assert.equal(hook1.data.invoice.balance, 1000);

  // Replay same eventId -> idempotent (duplicate: true, balance still 1000)
  const hookReplay = await req('POST', '/payments/webhook', payload, null, { 'x-bizmanager-signature': validSig });
  assert.equal(hookReplay.status, 200);
  assert.equal(hookReplay.data.duplicate, true);
  assert.equal((await req('GET', `/sales/invoice/${inv.data.id}`, null, token)).data.balance, 1000);

  // Hosted checkout settles remaining 1000 -> PAID
  const checkout = await req('POST', `/payments/public/${linkToken}/checkout`, { method: 'Card', amount: 1000 });
  assert.equal(checkout.status, 200);
  assert.equal(checkout.data.invoice.status, 'PAID');
  assert.equal(checkout.data.invoice.balance, 0);

  const poll = await req('GET', `/payments/link/${linkToken}/status`, null, token);
  assert.equal(poll.status, 200);
  assert.equal(poll.data.received, true);

  // Copilot forecast & Q&A
  const forecast = await req('GET', '/copilot/forecast', null, token);
  assert.equal(forecast.status, 200);
  assert.equal(forecast.data.summary.warningCount, 1);

  const askStock = await req('POST', '/copilot/ask', { question: 'Which products will stock out soon?' }, token);
  assert.equal(askStock.status, 200);
  assert.ok(askStock.data.table.rows.some((r) => r[0] === 'USB-C Dock'));

  const askOffDb = await req('POST', '/copilot/ask', { question: 'Who won the world cup?' }, token);
  assert.equal(askOffDb.status, 200);
  assert.ok(askOffDb.data.answer.includes("couldn't find data"));
});

test('Security (#16): Backup strips secrets, CSV/restore enforce limits and payload bounds', async () => {
  const signup = await req('POST', '/auth/signup', {
    businessName: 'Backup Safe Co',
    email: 'backup@test.local',
    password: 'password123',
    mobile: '9800000005'
  });
  const ownerToken = signup.data.token;

  // Manager cannot call /restore (OWNER only)
  await req(
    'POST',
    '/staff',
    { name: 'Mgr', email: 'mgr_bk@test.local', password: 'password123', role: 'MANAGER' },
    ownerToken
  );
  const mgrLogin = await req('POST', '/auth/login', { email: 'mgr_bk@test.local', password: 'password123' });
  assert.equal((await req('POST', '/reports/restore', { backup: { products: [] } }, mgrLogin.data.token)).status, 403);

  // Backup export must strip password hash
  const backup = await req('GET', '/reports/backup', null, ownerToken);
  assert.equal(backup.status, 200);
  assert.equal(backup.data.business.password, undefined);

  // CSV import > 2000 rows rejected
  const manyRows = ['name,sku,category,unit,cost,price,qty,threshold', ...Array.from({ length: 2005 }, (_, i) => `Item${i},S${i},Cat,pcs,10,20,5,2`)].join('\n');
  const csvOver = await req('POST', '/reports/import/csv/products', { csvData: manyRows }, ownerToken);
  assert.equal(csvOver.status, 400);

  // Global > 1mb payload rejected with 413 on standard route
  const hugeString = 'x'.repeat(1200 * 1024);
  const tooBig = await req('POST', '/products', { name: hugeString, price: 10, quantity: 1 }, ownerToken);
  assert.equal(tooBig.status, 413);
});

test('Security (#8, #18, #19): Single-use expiring password reset and rate limiting', async () => {
  await req('POST', '/auth/signup', {
    businessName: 'Reset Flow Co',
    email: 'resetflow@test.local',
    password: 'oldpassword1',
    mobile: '9800000006'
  });

  // Unknown email returns generic 200 without leaking existence or devResetUrl
  const unknownRes = await req('POST', '/auth/forgot-password', { email: 'nobody@test.local' });
  assert.equal(unknownRes.status, 200);
  assert.equal(unknownRes.data.devResetUrl, undefined);

  // Request token 1, then request token 2 -> token 1 must be invalidated
  const fp1 = await req('POST', '/auth/forgot-password', { email: 'resetflow@test.local' });
  assert.equal(fp1.status, 200);
  const token1 = new URL(fp1.data.devResetUrl).searchParams.get('token');

  const fp2 = await req('POST', '/auth/forgot-password', { email: 'resetflow@test.local' });
  const token2 = new URL(fp2.data.devResetUrl).searchParams.get('token');

  const staleAttempt = await req('POST', '/auth/reset-password', { token: token1, newPassword: 'newpassword1' });
  assert.equal(staleAttempt.status, 400);

  // Valid token2 resets password once
  const resetOk = await req('POST', '/auth/reset-password', { token: token2, newPassword: 'newpassword2' });
  assert.equal(resetOk.status, 200);

  // Replaying token2 must fail (single-use)
  const replayRes = await req('POST', '/auth/reset-password', { token: token2, newPassword: 'newpassword3' });
  assert.equal(replayRes.status, 400);

  // Old password rejected, new password succeeds
  assert.equal((await req('POST', '/auth/login', { email: 'resetflow@test.local', password: 'oldpassword1' })).status, 401);
  assert.equal((await req('POST', '/auth/login', { email: 'resetflow@test.local', password: 'newpassword2' })).status, 200);

  // Expired token rejected
  const fp3 = await req('POST', '/auth/forgot-password', { email: 'resetflow@test.local' });
  const token3 = new URL(fp3.data.devResetUrl).searchParams.get('token');
  const token3Hash = crypto.createHash('sha256').update(token3).digest('hex');
  db.get('passwordResets').find({ tokenHash: token3Hash }).assign({ expiresAt: new Date(Date.now() - 60000).toISOString() }).write();
  assert.equal((await req('POST', '/auth/reset-password', { token: token3, newPassword: 'newpassword4' })).status, 400);

  // #19: Password reset rate limiting (>5 per 15 min for same email hits 429)
  let resetLimited = false;
  for (let i = 0; i < 6; i++) {
    const r = await req('POST', '/auth/forgot-password', { email: 'ratelimit_reset@test.local' });
    if (r.status === 429) {
      resetLimited = true;
      break;
    }
  }
  assert.equal(resetLimited, true);

  // #18: Login rate limiting (>15 attempts for same email hits 429)
  let loginLimited = false;
  for (let i = 0; i < 18; i++) {
    const r = await req('POST', '/auth/login', { email: 'bruteforce@test.local', password: 'wrong' });
    if (r.status === 429) {
      loginLimited = true;
      break;
    }
  }
  assert.equal(loginLimited, true);
});

test('Security (Launch Audit): Server recomputes POS totals and blocks price/discount tampering', async () => {
  const signup = await req('POST', '/auth/signup', {
    businessName: 'Price Guard Store',
    email: 'priceguard@test.local',
    password: 'password123',
    mobile: '9800000007'
  });
  const ownerToken = signup.data.token;

  const prod = await req(
    'POST',
    '/products',
    { name: 'Pro Laptop', costPrice: 30000, price: 50000, quantity: 5 },
    ownerToken
  );

  await req(
    'POST',
    '/staff',
    { name: 'Cashier', email: 'pg_cashier@test.local', password: 'password123', role: 'CASHIER' },
    ownerToken
  );
  const cashLogin = await req('POST', '/auth/login', { email: 'pg_cashier@test.local', password: 'password123' });
  const cashierToken = cashLogin.data.token;

  // Tampered browser request: Cashier sends unitPrice=1, grandTotal=1, subtotal=1 for a 50000 item
  const tampered = await req(
    'POST',
    '/sales/invoice',
    {
      items: [{ productId: prod.data.id, productName: 'Pro Laptop', quantity: 1, unitPrice: 1, total: 1 }],
      subtotal: 1,
      grandTotal: 1,
      amountPaid: 1,
      paymentMethod: 'Cash'
    },
    cashierToken
  );
  assert.equal(tampered.status, 201);
  assert.equal(tampered.data.grandTotal, 50000);
  assert.equal(tampered.data.items[0].unitPrice, 50000);
  assert.equal(tampered.data.amountPaid, 1);
  assert.equal(tampered.data.balance, 49999);
  assert.equal(tampered.data.status, 'PARTIAL');

  // Negative quantity, negative discount, and invalid taxRate rejected with 400
  assert.equal(
    (await req('POST', '/sales/invoice', { items: [{ productId: prod.data.id, quantity: -2 }] }, cashierToken)).status,
    400
  );
  assert.equal(
    (await req('POST', '/sales/invoice', { items: [{ productId: prod.data.id, quantity: 1 }], discountTotal: -50 }, ownerToken)).status,
    400
  );
  assert.equal(
    (await req('POST', '/sales/invoice', { items: [{ productId: prod.data.id, quantity: 1 }], taxRate: 150 }, ownerToken)).status,
    400
  );
});

test('security headers, CORS restrictions, and route input validation', async () => {
  const secRes = await fetch(`${baseUrl}/health`);
  await secRes.text();
  assert.equal(secRes.status, 200);
  assert.equal(secRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(secRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(secRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.ok(secRes.headers.get('content-security-policy'));
  assert.equal(secRes.headers.get('x-powered-by'), null);

  const deniedCors = await fetch(`${baseUrl}/auth/login`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' }
  });
  await deniedCors.text();
  assert.equal(deniedCors.headers.get('access-control-allow-origin'), null);

  const allowedCors = await fetch(`${baseUrl}/auth/login`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:5000', 'Access-Control-Request-Method': 'POST' }
  });
  await allowedCors.text();
  assert.equal(allowedCors.headers.get('access-control-allow-origin'), 'http://localhost:5000');

  const signup = await req('POST', '/auth/signup', {
    businessName: 'SecTest Store',
    ownerName: 'Sec Owner',
    email: 'sectest@example.com',
    password: 'Password123!',
    mobile: '9876500001'
  });
  assert.equal(signup.status, 201);
  const secToken = signup.data.token;

  assert.equal((await req('POST', '/products', { name: 'BadPrice', price: -5, quantity: 1 }, secToken)).status, 400);
  assert.equal((await req('POST', '/products', { name: 'BadQty', price: 10, quantity: -2 }, secToken)).status, 400);
  assert.equal((await req('POST', '/products', { name: '   ', price: 10, quantity: 1 }, secToken)).status, 400);

  const goodProd = await req('POST', '/products', { name: 'Good Item', price: 50, quantity: 5 }, secToken);
  assert.equal(goodProd.status, 201);

  const goodSup = await req('POST', '/suppliers', { name: 'Acme Supply', phone: '9876500002' }, secToken);
  assert.equal(goodSup.status, 201);

  assert.equal(
    (
      await req(
        'POST',
        '/suppliers/purchase',
        { supplierId: goodSup.data.id, items: [{ productId: goodProd.data.id, qty: -1, unitCost: 20 }] },
        secToken
      )
    ).status,
    400
  );
  assert.equal(
    (
      await req(
        'POST',
        '/suppliers/purchase',
        { supplierId: goodSup.data.id, items: [{ productId: goodProd.data.id, qty: 2, unitCost: -10 }] },
        secToken
      )
    ).status,
    400
  );

  const goodCust = await req('POST', '/customers', { name: 'Valid Customer', phone: '9876500003' }, secToken);
  assert.equal(goodCust.status, 201);

  assert.equal((await req('PUT', `/customers/${goodCust.data.id}`, { name: '' }, secToken)).status, 400);
  assert.equal((await req('PUT', '/business/profile', { businessName: '   ' }, secToken)).status, 400);

  // Create a credit invoice + payment link, then verify ENABLE_DEMO_CHECKOUT=false blocks simulated checkout
  const dueInvoice = await req(
    'POST',
    '/sales/invoice',
    {
      customerId: goodCust.data.id,
      items: [{ productId: goodProd.data.id, quantity: 1 }],
      amountPaid: 0,
      paymentMethod: 'Credit/Due'
    },
    secToken
  );
  assert.equal(dueInvoice.status, 201);

  const payLink = await req('POST', '/payments/link', { invoiceId: dueInvoice.data.id }, secToken);
  assert.equal(payLink.status, 201);

  const prevDemoFlag = process.env.ENABLE_DEMO_CHECKOUT;
  process.env.ENABLE_DEMO_CHECKOUT = 'false';
  try {
    const pubDisabled = await req('GET', `/payments/public/${payLink.data.linkToken}`);
    assert.equal(pubDisabled.status, 200);
    assert.equal(pubDisabled.data.demoCheckoutEnabled, false);

    const blockedCheckout = await req('POST', `/payments/public/${payLink.data.linkToken}/checkout`, {
      method: 'UPI',
      amount: 50
    });
    assert.equal(blockedCheckout.status, 403);
  } finally {
    if (prevDemoFlag === undefined) delete process.env.ENABLE_DEMO_CHECKOUT;
    else process.env.ENABLE_DEMO_CHECKOUT = prevDemoFlag;
  }

  // Razorpay config & HMAC-SHA256 payment verification (POS + Public Link Checkout)
  const prevRzpId = process.env.RAZORPAY_KEY_ID;
  const prevRzpSecret = process.env.RAZORPAY_KEY_SECRET;
  process.env.RAZORPAY_KEY_ID = 'rzp_test_bizmanager_123';
  process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret_key_for_hmac_verification_999';
  try {
    const cfg = await req('GET', '/payments/config');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.data.razorpayEnabled, true);
    assert.equal(cfg.data.razorpayKeyId, 'rzp_test_bizmanager_123');
    assert.equal(cfg.data.mode, 'test');
    assert.equal(cfg.data.keySecret, undefined);

    // Invalid signature must return 401
    const badVerify = await req(
      'POST',
      `/payments/public/${payLink.data.linkToken}/razorpay-verify`,
      {
        razorpay_order_id: 'order_test_001',
        razorpay_payment_id: 'pay_test_001',
        razorpay_signature: 'deadbeef',
        amount: 50
      }
    );
    assert.equal(badVerify.status, 401);

    // POS verify without settleCustomerDues must NOT touch existing due invoice
    const posSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update('order_pos_001|pay_pos_001')
      .digest('hex');
    const posVerify = await req(
      'POST',
      '/payments/razorpay/verify',
      {
        razorpay_order_id: 'order_pos_001',
        razorpay_payment_id: 'pay_pos_001',
        razorpay_signature: posSig,
        customerId: goodCust.data.id,
        amount: 50
      },
      secToken
    );
    assert.equal(posVerify.status, 200);
    assert.equal(posVerify.data.verified, true);
    assert.equal(posVerify.data.invoices, undefined);

    // Valid signature on public link settles invoice & prevents duplicate replay
    const validSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update('order_test_001|pay_test_001')
      .digest('hex');
    const okVerify = await req(
      'POST',
      `/payments/public/${payLink.data.linkToken}/razorpay-verify`,
      {
        razorpay_order_id: 'order_test_001',
        razorpay_payment_id: 'pay_test_001',
        razorpay_signature: validSig,
        amount: 50
      }
    );
    assert.equal(okVerify.status, 200);
    assert.equal(okVerify.data.verified, true);
    assert.equal(okVerify.data.invoice.status, 'PAID');
    assert.equal(okVerify.data.invoice.balance, 0);

    const replayVerify = await req(
      'POST',
      `/payments/public/${payLink.data.linkToken}/razorpay-verify`,
      {
        razorpay_order_id: 'order_test_001',
        razorpay_payment_id: 'pay_test_001',
        razorpay_signature: validSig,
        amount: 50
      }
    );
    assert.equal(replayVerify.status, 200);
    assert.equal(replayVerify.data.duplicate, true);

    const tidbCfg = db.parseMysqlConfig({
      MYSQL_URL: 'mysql://user1:pass1@gateway01.ap-southeast-1.prod.aws.tidbcloud.com:4000/sys?ssl={"rejectUnauthorized":true}'
    });
    assert.equal(tidbCfg.host, 'gateway01.ap-southeast-1.prod.aws.tidbcloud.com');
    assert.equal(tidbCfg.port, 4000);
    assert.equal(tidbCfg.database, 'bizmanager');
    assert.equal(tidbCfg.ssl?.rejectUnauthorized, true);
    assert.equal(db.parseMysqlConfig({}), null);
  } finally {
    if (prevRzpId === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = prevRzpId;
    if (prevRzpSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = prevRzpSecret;
  }
});

test('Electronics account scoping: variant/color, IMEI intake, unlisted IMEI billing', async () => {
  // Standard business must NOT have electronicsSerialMode
  const genSignup = await req('POST', '/auth/signup', {
    businessName: 'General Hardware',
    ownerName: 'Gen Owner',
    email: 'general@biz.test',
    password: 'Password123!',
    mobile: '9876511111'
  });
  assert.equal(genSignup.status, 201);
  const genProfile = await req('GET', '/business/profile', null, genSignup.data.token);
  assert.equal(genProfile.data.electronicsSerialMode, false);
  assert.equal(genProfile.data.disableLowStockAlerts, false);

  // Sunny Electronics account disables low-stock alerts
  const sunnySignup = await req('POST', '/auth/signup', {
    businessName: 'Sunny Electronics',
    ownerName: 'Ramesh',
    email: 'rameshsatra18@gmail.com',
    password: 'Password123!',
    mobile: '9876500001'
  });
  assert.equal(sunnySignup.status, 201);
  const sunnyProfile = await req('GET', '/business/profile', null, sunnySignup.data.token);
  assert.equal(sunnyProfile.data.disableLowStockAlerts, true);
  await req(
    'POST',
    '/products',
    { name: 'Test 1pc Phone', price: 15000, quantity: 1, lowStockThreshold: 5 },
    sunnySignup.data.token
  );
  const sunnyDash = await req('GET', '/sales/dashboard/stats', null, sunnySignup.data.token);
  assert.equal(sunnyDash.data.lowStockCount, 0);
  assert.equal(sunnyDash.data.disableLowStockAlerts, true);

  // Smart Electronics account gets electronicsSerialMode: true
  const elecSignup = await req('POST', '/auth/signup', {
    businessName: 'Smart Electronics',
    ownerName: 'Aatman',
    email: 'smartelectronics1@gmail.com',
    password: 'Password123!',
    mobile: '7021724584'
  });
  assert.equal(elecSignup.status, 201);
  const elecToken = elecSignup.data.token;
  const elecProfile = await req('GET', '/business/profile', null, elecToken);
  assert.equal(elecProfile.data.electronicsSerialMode, true);

  // Create product with variant, color, and initial IMEI
  const phoneProd = await req(
    'POST',
    '/products',
    {
      name: 'Samsung Galaxy S24',
      variant: '8GB / 256GB',
      color: 'Onyx Black',
      serialNumbers: ['351111111111111'],
      price: 75000,
      quantity: 1
    },
    elecToken
  );
  assert.equal(phoneProd.status, 201);
  assert.equal(phoneProd.data.variant, '8GB / 256GB');
  assert.equal(phoneProd.data.color, 'Onyx Black');
  assert.deepEqual(phoneProd.data.serialNumbers, ['351111111111111']);

  // Select product and scan another IMEI -> increments quantity & stores IMEI
  const intake = await req(
    'POST',
    `/products/${phoneProd.data.id}/serials`,
    { serials: ['352222222222222', '351111111111111'] },
    elecToken
  );
  assert.equal(intake.status, 200);
  assert.equal(intake.data.added.length, 1);
  assert.equal(intake.data.duplicates.length, 1);
  assert.equal(intake.data.product.quantity, 2);
  assert.deepEqual(intake.data.product.serialNumbers, ['351111111111111', '352222222222222']);

  // Cashier under Smart Electronics can also bill an unlisted phone by scanning IMEI
  const cashierCreate = await req(
    'POST',
    '/staff',
    { name: 'Counter Cashier', email: 'cashier@smart.test', password: 'Password123!', role: 'CASHIER' },
    elecToken
  );
  assert.equal(cashierCreate.status, 201);
  const cashierLogin = await req('POST', '/auth/login', {
    email: 'cashier@smart.test',
    password: 'Password123!'
  });
  assert.equal(cashierLogin.status, 200);
  const cashierToken = cashierLogin.data.token;

  const billRes = await req(
    'POST',
    '/sales/invoice',
    {
      items: [
        { productId: phoneProd.data.id, quantity: 1, imei: '351111111111111' },
        {
          productId: null,
          productName: 'iPhone 15',
          variant: '128GB',
          color: 'Blue',
          imei: '359988776655443',
          unitPrice: 68000,
          quantity: 1
        }
      ],
      amountPaid: 143000,
      paymentMethod: 'UPI'
    },
    cashierToken
  );
  assert.equal(billRes.status, 201);
  assert.equal(billRes.data.items[0].imei, '351111111111111');
  assert.equal(billRes.data.items[0].variant, '8GB / 256GB');
  assert.equal(billRes.data.items[1].imei, '359988776655443');
  assert.equal(billRes.data.items[1].color, 'Blue');

  // Sold IMEI was removed from product stock
  const updatedProd = await req('GET', `/products/${phoneProd.data.id}`, null, elecToken);
  assert.equal(updatedProd.data.quantity, 1);
  assert.deepEqual(updatedProd.data.serialNumbers, ['352222222222222']);

  // EMI billing with full down payment paid -> NO customer due for financed amount
  const emiBill = await req(
    'POST',
    '/sales/invoice',
    {
      items: [{ productId: phoneProd.data.id, quantity: 1, imei: '352222222222222' }],
      amountPaid: 15000,
      paymentMethod: 'Cash',
      emi: {
        isEmi: true,
        financeCompany: 'Bajaj',
        downPayment: 15000,
        emiAmount: 5000,
        tenureMonths: 12
      }
    },
    elecToken
  );
  assert.equal(emiBill.status, 201);
  assert.equal(emiBill.data.amountPaid, 15000);
  assert.equal(emiBill.data.balance, 0);
  assert.equal(emiBill.data.status, 'PAID');
  assert.equal(emiBill.data.emi.financeCompany, 'Bajaj');
  assert.equal(emiBill.data.emi.financedAmount, 60000);
  assert.equal(emiBill.data.emi.disbursed, false);

  // Cashier cannot record finance disbursement
  const cashierDisb = await req(
    'PUT',
    `/sales/invoice/${emiBill.data.id}/disbursement`,
    { amount: 59000, markSettled: true },
    cashierToken
  );
  assert.equal(cashierDisb.status, 403);

  // Owner records Bajaj disbursement later (with Rs. 1000 dealer fee/deduction)
  const ownerDisb = await req(
    'PUT',
    `/sales/invoice/${emiBill.data.id}/disbursement`,
    { amount: 59000, reference: 'BJF-UTR-7788', markSettled: true },
    elecToken
  );
  assert.equal(ownerDisb.status, 200);
  assert.equal(ownerDisb.data.emi.disbursed, true);
  assert.equal(ownerDisb.data.emi.disbursementAmount, 59000);
  assert.equal(ownerDisb.data.emi.dealerDeduction, 1000);
  assert.equal(ownerDisb.data.amountPaid, 74000);
  assert.equal(ownerDisb.data.status, 'PAID');
  assert.equal(ownerDisb.data.balance, 0);

  // Partial down payment on EMI keeps ONLY unpaid down payment as customer due
  const partialDpBill = await req(
    'POST',
    '/sales/invoice',
    {
      items: [
        {
          productId: null,
          productName: 'iPhone 16',
          imei: '358888777766665',
          unitPrice: 70000,
          quantity: 1
        }
      ],
      amountPaid: 6000,
      paymentMethod: 'Cash',
      emi: {
        isEmi: true,
        financeCompany: 'IDFC',
        downPayment: 10000,
        emiAmount: 5000,
        tenureMonths: 12
      }
    },
    elecToken
  );
  assert.equal(partialDpBill.status, 201);
  assert.equal(partialDpBill.data.amountPaid, 6000);
  assert.equal(partialDpBill.data.balance, 4000);
  assert.equal(partialDpBill.data.status, 'PARTIAL');
  assert.equal(partialDpBill.data.emi.financedAmount, 60000);

  const dpCollect = await req(
    'PUT',
    `/sales/invoice/${partialDpBill.data.id}/pay`,
    { amount: 4000, method: 'UPI' },
    elecToken
  );
  assert.equal(dpCollect.status, 200);
  assert.equal(dpCollect.data.balance, 0);
  assert.equal(dpCollect.data.status, 'PAID');
  assert.equal(dpCollect.data.emi.downPaymentPaid, 10000);
});
