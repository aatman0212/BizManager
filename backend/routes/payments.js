const express = require('express');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const authMiddleware = require('../middleware/auth');
const { requireRole } = authMiddleware;
const { syncInvoice } = require('../mysql_sync');
const { getWebhookSecret } = require('../config/secrets');

const router = express.Router();

function isDemoCheckoutEnabled() {
  if (process.env.ENABLE_DEMO_CHECKOUT === 'false') return false;
  if (process.env.ENABLE_DEMO_CHECKOUT === 'true') return true;
  // Disable simulated auto-checkout by default in production or whenever real Razorpay keys are configured
  if (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) return false;
  if (process.env.NODE_ENV === 'production') return false;
  return true;
}

function signPayload(rawBody, secret = getWebhookSecret()) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a.trim(), 'utf8');
  const bufB = Buffer.from(b.trim(), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifySignature(rawBody, signature, source = 'webhook') {
  const secret =
    source === 'razorpay' && process.env.RAZORPAY_WEBHOOK_SECRET
      ? process.env.RAZORPAY_WEBHOOK_SECRET
      : getWebhookSecret();
  return timingSafeHexEqual(signature, signPayload(rawBody, secret));
}

function getRazorpayCredentials() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
  return {
    enabled: Boolean(keyId && keySecret),
    keyId: keyId || null,
    keySecret: keySecret || null,
    mode: keyId.startsWith('rzp_live_') ? 'live' : 'test'
  };
}

function verifyRazorpayPaymentSignature(orderId, paymentId, signature, keySecret) {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expected = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return timingSafeHexEqual(signature, expected);
}

async function createRazorpayOrder({ amountRupees, receipt, notes = {} }) {
  const creds = getRazorpayCredentials();
  if (!creds.enabled) {
    const err = new Error('Razorpay credentials are not configured on the server.');
    err.statusCode = 503;
    throw err;
  }

  const numericAmount = Number(amountRupees);
  if (!Number.isFinite(numericAmount) || numericAmount < 1) {
    const err = new Error('Minimum online Razorpay payment amount is 1.00.');
    err.statusCode = 400;
    throw err;
  }

  const amountPaise = Math.round(numericAmount * 100);
  const auth = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64');

  const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt: String(receipt || `rcpt_${Date.now()}`).slice(0, 40),
      notes
    })
  });

  const data = await rzpRes.json().catch(() => ({}));
  if (!rzpRes.ok || !data.id) {
    const err = new Error(data?.error?.description || 'Failed to create Razorpay order.');
    err.statusCode = 502;
    throw err;
  }

  return {
    orderId: data.id,
    amount: data.amount,
    amountRupees: Number((data.amount / 100).toFixed(2)),
    currency: data.currency || 'INR',
    keyId: creds.keyId,
    mode: creds.mode
  };
}

function applyVerifiedPaymentToInvoice({
  invoice,
  rawAmount,
  method = 'Razorpay',
  gatewayRef,
  eventId,
  linkRecord = null,
  provider = 'razorpay_checkout',
  eventType = 'payment.captured',
  notePrefix = 'Online Payment'
}) {
  if (Number(invoice.balance) <= 0) {
    const noopLog = {
      id: uuidv4(),
      eventId,
      businessId: invoice.businessId,
      invoiceId: invoice.id,
      linkToken: linkRecord?.linkToken || null,
      provider,
      event: eventType,
      amount: 0,
      signatureValid: true,
      status: 'IGNORED_ALREADY_PAID',
      message: `Invoice #${invoice.invoiceNumber} is already fully paid.`,
      gatewayRef,
      receivedAt: new Date().toISOString()
    };
    db.get('webhookLogs').push(noopLog).write();
    return { invoice, log: noopLog };
  }

  const payAmount = rawAmount > 0 ? Math.min(rawAmount, Number(invoice.balance)) : Number(invoice.balance);
  const newAmountPaid = Number((Number(invoice.amountPaid || 0) + payAmount).toFixed(2));
  const newBalance = Math.max(0, Number((Number(invoice.grandTotal) - newAmountPaid).toFixed(2)));
  const newStatus = newBalance === 0 ? 'PAID' : 'PARTIAL';
  const now = new Date().toISOString();

  const paymentEntry = {
    id: uuidv4(),
    amount: payAmount,
    method,
    notes: `${notePrefix} (${gatewayRef})`,
    gatewayRef,
    eventId,
    date: now
  };

  const updatedHistory = [...(invoice.paymentHistory || []), paymentEntry];

  db.get('invoices')
    .find({ id: invoice.id, businessId: invoice.businessId })
    .assign({
      amountPaid: newAmountPaid,
      balance: newBalance,
      status: newStatus,
      paymentHistory: updatedHistory
    })
    .write();

  const updatedInvoice = db.get('invoices').find({ id: invoice.id, businessId: invoice.businessId }).value();
  syncInvoice(updatedInvoice);

  if (linkRecord) {
    db.get('paymentLinks')
      .find({ id: linkRecord.id })
      .assign({
        status: newBalance === 0 ? 'PAID' : 'PARTIAL',
        paidAt: now
      })
      .write();
  }

  const processedLog = {
    id: uuidv4(),
    eventId,
    businessId: invoice.businessId,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    linkToken: linkRecord?.linkToken || null,
    provider,
    event: eventType,
    amount: payAmount,
    signatureValid: true,
    status: 'PROCESSED',
    message: `Settled ${payAmount} on #${invoice.invoiceNumber} (${newStatus}).`,
    gatewayRef,
    receivedAt: now
  };
  db.get('webhookLogs').push(processedLog).write();

  return { invoice: updatedInvoice, log: processedLog };
}

function getBaseOrigin(req) {
  const configured = process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL;
  if (configured) return configured.trim().replace(/\/$/, '');
  const origin = req.headers.origin;
  if (origin) return origin.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost:5000';
  return `${proto}://${host}`;
}

function processWebhookEvent(rawBody, signature, source = 'webhook') {
  const sigValid = verifySignature(rawBody, signature, source);
  let payload = {};
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { httpStatus: 400, body: { message: 'Invalid JSON webhook payload.' } };
  }

  // Normalize either BizManager native payload or Razorpay payment_link.paid payload
  const rzpLink = payload?.payload?.payment_link?.entity;
  const rzpPay = payload?.payload?.payment?.entity;

  const eventId = payload.eventId || rzpPay?.id || payload.id || `evt_${uuidv4().slice(0, 12)}`;
  const eventType = payload.event || 'payment.captured';
  const linkToken = payload.linkToken || rzpLink?.reference_id || null;
  const invoiceId = payload.invoiceId || rzpLink?.notes?.invoiceId || null;
  const gatewayRef = payload.gatewayRef || rzpPay?.id || `TXN-${Date.now()}`;
  const method = payload.method || (rzpPay?.method ? rzpPay.method.toUpperCase() : 'Online');
  const rawAmount = payload.amount !== undefined ? Number(payload.amount) : rzpPay ? Number(rzpPay.amount) / 100 : 0;

  if (!sigValid) {
    const linkRec = linkToken ? db.get('paymentLinks').find({ linkToken }).value() : null;
    const invRec = invoiceId ? db.get('invoices').find({ id: invoiceId }).value() : null;
    const rejectedLog = {
      id: uuidv4(),
      eventId,
      businessId: linkRec?.businessId || invRec?.businessId || payload.businessId || 'UNKNOWN',
      invoiceId: invRec?.id || invoiceId || null,
      linkToken,
      provider: source,
      event: eventType,
      amount: rawAmount,
      signatureValid: false,
      status: 'REJECTED_SIGNATURE',
      message: 'HMAC-SHA256 signature verification failed.',
      gatewayRef,
      receivedAt: new Date().toISOString()
    };
    db.get('webhookLogs').push(rejectedLog).write();
    return { httpStatus: 401, body: { message: 'Invalid webhook signature.', log: rejectedLog } };
  }

  // Idempotency check: never double-credit the same processed eventId
  const alreadyProcessed = db.get('webhookLogs').find({ eventId, status: 'PROCESSED' }).value();
  if (alreadyProcessed) {
    return {
      httpStatus: 200,
      body: {
        received: true,
        duplicate: true,
        message: 'Duplicate webhook event ignored (idempotent).',
        log: alreadyProcessed
      }
    };
  }

  const linkRecord = linkToken ? db.get('paymentLinks').find({ linkToken }).value() : null;
  const targetInvoiceId = invoiceId || linkRecord?.invoiceId;
  const invoice = targetInvoiceId ? db.get('invoices').find({ id: targetInvoiceId }).value() : null;

  if (!invoice) {
    return { httpStatus: 404, body: { message: 'Target invoice not found for webhook.' } };
  }

  const { invoice: updatedInvoice, log } = applyVerifiedPaymentToInvoice({
    invoice,
    rawAmount,
    method,
    gatewayRef,
    eventId,
    linkRecord,
    provider: source,
    eventType,
    notePrefix: 'Online Payment Link'
  });

  return {
    httpStatus: 200,
    body: {
      received: true,
      duplicate: false,
      invoice: updatedInvoice,
      log
    }
  };
}

// GET /api/payments/config - public gateway capability flag (never exposes secrets)
router.get('/config', (_req, res) => {
  const creds = getRazorpayCredentials();
  res.json({
    razorpayEnabled: creds.enabled,
    razorpayKeyId: creds.enabled ? creds.keyId : null,
    mode: creds.mode,
    demoCheckoutEnabled: isDemoCheckoutEnabled()
  });
});

// POST /api/payments/razorpay/order - create Razorpay Order for POS checkout or due collection
router.post('/razorpay/order', authMiddleware, async (req, res) => {
  const businessId = req.user.businessId;
  const { amount, invoiceId, customerId, receipt } = req.body || {};
  let payAmount = Number(amount);

  if (invoiceId) {
    const invoice = db.get('invoices').find({ id: invoiceId, businessId }).value();
    if (!invoice) {
      return res.status(404).json({ message: 'Invoice not found.' });
    }
    const due = Number(invoice.balance || 0);
    if (due <= 0) {
      return res.status(400).json({ message: 'Invoice is already fully paid.' });
    }
    payAmount = Number.isFinite(payAmount) && payAmount > 0 ? Math.min(payAmount, due) : due;
  }

  try {
    const order = await createRazorpayOrder({
      amountRupees: payAmount,
      receipt: receipt || (invoiceId ? `inv_${String(invoiceId).slice(0, 12)}` : `pos_${Date.now()}`),
      notes: {
        businessId,
        invoiceId: invoiceId || '',
        customerId: customerId || ''
      }
    });
    return res.status(201).json(order);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ message: err.message });
  }
});

// POST /api/payments/razorpay/verify - verify Razorpay Checkout signature & settle invoice/dues if applicable
router.post('/razorpay/verify', authMiddleware, (req, res) => {
  const businessId = req.user.businessId;
  const {
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
    invoiceId,
    customerId,
    settleCustomerDues = false,
    amount,
    method = 'Razorpay'
  } = req.body || {};

  const creds = getRazorpayCredentials();
  if (!creds.enabled) {
    return res.status(503).json({ message: 'Razorpay credentials are not configured on the server.' });
  }

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ message: 'razorpay_order_id, razorpay_payment_id, and razorpay_signature are required.' });
  }

  const valid = verifyRazorpayPaymentSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature, creds.keySecret);
  if (!valid) {
    db.get('webhookLogs')
      .push({
        id: uuidv4(),
        eventId: razorpay_payment_id,
        businessId,
        invoiceId: invoiceId || null,
        linkToken: null,
        provider: 'razorpay_checkout',
        event: 'payment.verify_failed',
        amount: Number(amount) || 0,
        signatureValid: false,
        status: 'REJECTED_SIGNATURE',
        message: 'Razorpay HMAC-SHA256 payment signature verification failed.',
        gatewayRef: razorpay_payment_id,
        receivedAt: new Date().toISOString()
      })
      .write();
    return res.status(401).json({ message: 'Invalid Razorpay payment signature.' });
  }

  const alreadyProcessed = db.get('webhookLogs').find({ eventId: razorpay_payment_id, status: 'PROCESSED' }).value();
  if (alreadyProcessed) {
    return res.json({ verified: true, duplicate: true, paymentId: razorpay_payment_id, orderId: razorpay_order_id, log: alreadyProcessed });
  }

  const payAmount = Number(amount) || 0;

  if (invoiceId) {
    const invoice = db.get('invoices').find({ id: invoiceId, businessId }).value();
    if (!invoice) {
      return res.status(404).json({ message: 'Target invoice not found.' });
    }
    const activeLink = db.get('paymentLinks').find({ businessId, invoiceId: invoice.id, status: 'ACTIVE' }).value() || null;
    const { invoice: updatedInvoice, log } = applyVerifiedPaymentToInvoice({
      invoice,
      rawAmount: payAmount,
      method,
      gatewayRef: razorpay_payment_id,
      eventId: razorpay_payment_id,
      linkRecord: activeLink,
      provider: 'razorpay_checkout',
      eventType: 'payment.verified',
      notePrefix: `Razorpay (${razorpay_order_id})`
    });
    return res.json({
      verified: true,
      duplicate: false,
      paymentId: razorpay_payment_id,
      orderId: razorpay_order_id,
      invoice: updatedInvoice,
      log
    });
  }

  if (settleCustomerDues && customerId && payAmount > 0) {
    const unpaidInvoices = (db.get('invoices').filter({ businessId, customerId }).value() || [])
      .filter((inv) => Number(inv.balance) > 0)
      .sort((a, b) => new Date(a.date) - new Date(b.date));

    let remaining = payAmount;
    const settledInvoices = [];
    let lastLog = null;
    for (let i = 0; i < unpaidInvoices.length && remaining > 0; i++) {
      const inv = unpaidInvoices[i];
      const alloc = Math.min(remaining, Number(inv.balance));
      const resInv = applyVerifiedPaymentToInvoice({
        invoice: inv,
        rawAmount: alloc,
        method,
        gatewayRef: razorpay_payment_id,
        eventId: i === 0 ? razorpay_payment_id : `${razorpay_payment_id}_${i}`,
        provider: 'razorpay_checkout',
        eventType: 'payment.verified',
        notePrefix: `Razorpay (${razorpay_order_id})`
      });
      settledInvoices.push(resInv.invoice);
      lastLog = resInv.log;
      remaining = Number((remaining - alloc).toFixed(2));
    }

    if (settledInvoices.length > 0) {
      return res.json({
        verified: true,
        duplicate: false,
        paymentId: razorpay_payment_id,
        orderId: razorpay_order_id,
        invoices: settledInvoices,
        log: lastLog
      });
    }
  }

  // Verified POS transaction (invoice will be created immediately by POS checkout)
  const posLog = {
    id: uuidv4(),
    eventId: razorpay_payment_id,
    businessId,
    invoiceId: null,
    linkToken: null,
    provider: 'razorpay_checkout',
    event: 'payment.verified_pos',
    amount: payAmount,
    signatureValid: true,
    status: 'PROCESSED',
    message: `Verified Razorpay POS payment ${razorpay_payment_id} (${payAmount}).`,
    gatewayRef: razorpay_payment_id,
    receivedAt: new Date().toISOString()
  };
  db.get('webhookLogs').push(posLog).write();

  return res.json({
    verified: true,
    duplicate: false,
    paymentId: razorpay_payment_id,
    orderId: razorpay_order_id,
    amount: payAmount,
    log: posLog
  });
});

// POST /api/payments/link - generate or reuse an active payment link for an invoice
router.post('/link', authMiddleware, async (req, res) => {
  const businessId = req.user.businessId;
  const { invoiceId, amount } = req.body;

  if (!invoiceId) {
    return res.status(400).json({ message: 'invoiceId is required.' });
  }

  const invoice = db.get('invoices').find({ id: invoiceId, businessId }).value();
  if (!invoice) {
    return res.status(404).json({ message: 'Invoice not found.' });
  }

  const dueAmount = Number(invoice.balance || 0);
  if (dueAmount <= 0) {
    return res.status(400).json({ message: 'Invoice is already fully paid.' });
  }

  const linkAmount = amount && Number(amount) > 0 ? Math.min(Number(amount), dueAmount) : dueAmount;

  // Reuse an active link for the same invoice & amount if one exists
  const existing = db
    .get('paymentLinks')
    .find({ businessId, invoiceId: invoice.id, status: 'ACTIVE', amount: linkAmount })
    .value();
  if (existing) {
    return res.json(existing);
  }

  const linkToken = crypto.randomBytes(12).toString('hex');
  const origin = getBaseOrigin(req);
  let provider = 'hosted';
  let externalId = null;
  let paymentUrl = `${origin}/pay/${linkToken}`;

  // Optional live/test Razorpay Payment Link integration when credentials are configured
  if (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
    try {
      const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
      const rzpRes = await fetch('https://api.razorpay.com/v1/payment_links', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          amount: Math.round(linkAmount * 100),
          currency: 'INR',
          reference_id: linkToken,
          description: `Invoice #${invoice.invoiceNumber}`,
          customer: {
            name: invoice.customerName || 'Customer',
            contact: invoice.customerPhone || undefined
          },
          notes: { invoiceId: invoice.id, businessId },
          callback_url: `${origin}/pay/${linkToken}`,
          callback_method: 'get'
        })
      });
      if (rzpRes.ok) {
        const rzpData = await rzpRes.json();
        provider = 'razorpay';
        externalId = rzpData.id;
        paymentUrl = rzpData.short_url || paymentUrl;
      }
    } catch {
      // Fall back gracefully to built-in hosted checkout link
    }
  }

  const linkRecord = {
    id: uuidv4(),
    linkToken,
    businessId,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    customerName: invoice.customerName || 'Walk-in Customer',
    customerPhone: invoice.customerPhone || '',
    amount: linkAmount,
    provider,
    externalId,
    paymentUrl,
    status: 'ACTIVE',
    createdBy: {
      userId: req.user.userId || null,
      name: req.user.userName || req.user.email || 'Owner',
      role: req.user.role || 'OWNER'
    },
    createdAt: new Date().toISOString(),
    paidAt: null
  };

  db.get('paymentLinks').push(linkRecord).write();
  res.status(201).json(linkRecord);
});

// GET /api/payments/link/:linkToken/status - live polling endpoint to check if due payment was received
router.get('/link/:linkToken/status', authMiddleware, (req, res) => {
  const businessId = req.user.businessId;
  const link = db.get('paymentLinks').find({ linkToken: req.params.linkToken, businessId }).value();
  if (!link) {
    return res.status(404).json({ message: 'Payment link not found.' });
  }

  const invoice = db.get('invoices').find({ id: link.invoiceId, businessId }).value();
  if (!invoice) {
    return res.status(404).json({ message: 'Invoice not found.' });
  }

  const logs = db
    .get('webhookLogs')
    .filter({ businessId, linkToken: link.linkToken, status: 'PROCESSED' })
    .value() || [];
  const latestWebhook = logs.sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt))[0] || null;
  const history = invoice.paymentHistory || [];
  const latestPayment = history.length > 0 ? history[history.length - 1] : null;

  const isLinkSettled = link.status === 'PAID' || link.status === 'PARTIAL' || Number(invoice.balance) <= 0;

  res.json({
    linkToken: link.linkToken,
    linkStatus: Number(invoice.balance) <= 0 ? 'PAID' : link.status,
    received: Boolean(latestWebhook) || isLinkSettled,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    invoiceStatus: invoice.status,
    grandTotal: invoice.grandTotal,
    amountPaid: invoice.amountPaid,
    balance: invoice.balance,
    latestPayment,
    latestWebhook,
    checkedAt: new Date().toISOString()
  });
});

// GET /api/payments/links - list generated payment links for this business
router.get('/links', authMiddleware, (req, res) => {
  const businessId = req.user.businessId;
  const links = db.get('paymentLinks').filter({ businessId }).value() || [];
  res.json(links.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
});

// GET /api/payments/webhook-logs - list webhook verification audit logs (OWNER / MANAGER)
router.get('/webhook-logs', authMiddleware, requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const logs = db.get('webhookLogs').filter({ businessId }).value() || [];
  res.json(logs.slice().sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt)));
});

// GET /api/payments/public/:linkToken - public invoice checkout view (no auth required)
router.get('/public/:linkToken', (req, res) => {
  const link = db.get('paymentLinks').find({ linkToken: req.params.linkToken }).value();
  if (!link) {
    return res.status(404).json({ message: 'Payment link not found or expired.' });
  }

  const invoice = db.get('invoices').find({ id: link.invoiceId, businessId: link.businessId }).value();
  if (!invoice) {
    return res.status(404).json({ message: 'Invoice associated with this payment link no longer exists.' });
  }

  const business = db.get('businesses').find({ id: link.businessId }).value() || {};

  const creds = getRazorpayCredentials();
  res.json({
    demoCheckoutEnabled: isDemoCheckoutEnabled(),
    razorpayEnabled: creds.enabled,
    razorpayKeyId: creds.enabled ? creds.keyId : null,
    link: {
      linkToken: link.linkToken,
      amount: link.amount,
      status: Number(invoice.balance) <= 0 ? 'PAID' : link.status,
      provider: link.provider,
      paymentUrl: link.paymentUrl || null,
      createdAt: link.createdAt,
      paidAt: link.paidAt
    },
    business: {
      businessName: business.businessName || 'BizManager Store',
      mobile: business.mobile || '',
      address: business.address || '',
      gstin: business.gstin || '',
      currency: business.currency || '₹',
      upiId: business.upiId || ''
    },
    invoice: {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      customerName: invoice.customerName || 'Customer',
      date: invoice.date,
      dueDate: invoice.dueDate,
      items: (invoice.items || []).map((it) => ({
        productName: it.productName,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        total: it.total
      })),
      subtotal: invoice.subtotal,
      discountTotal: invoice.discountTotal,
      taxTotal: invoice.taxTotal,
      grandTotal: invoice.grandTotal,
      amountPaid: invoice.amountPaid,
      balance: invoice.balance,
      status: invoice.status,
      paymentHistory: invoice.paymentHistory || []
    }
  });
});

// POST /api/payments/public/:linkToken/razorpay-order - create Razorpay Order for public invoice checkout
router.post('/public/:linkToken/razorpay-order', async (req, res) => {
  const link = db.get('paymentLinks').find({ linkToken: req.params.linkToken }).value();
  if (!link) {
    return res.status(404).json({ message: 'Payment link not found.' });
  }

  const invoice = db.get('invoices').find({ id: link.invoiceId, businessId: link.businessId }).value();
  if (!invoice) {
    return res.status(404).json({ message: 'Invoice not found.' });
  }

  const due = Number(invoice.balance || 0);
  if (due <= 0) {
    return res.status(400).json({ message: 'This invoice has already been paid in full.' });
  }

  const requested = Number(req.body?.amount);
  const payAmount = Number.isFinite(requested) && requested > 0 ? Math.min(requested, due) : due;

  try {
    const order = await createRazorpayOrder({
      amountRupees: payAmount,
      receipt: `link_${String(link.linkToken).slice(0, 16)}`,
      notes: {
        linkToken: link.linkToken,
        invoiceId: invoice.id,
        businessId: link.businessId
      }
    });
    return res.status(201).json(order);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ message: err.message });
  }
});

// POST /api/payments/public/:linkToken/razorpay-verify - verify public Razorpay Checkout payment
router.post('/public/:linkToken/razorpay-verify', (req, res) => {
  const link = db.get('paymentLinks').find({ linkToken: req.params.linkToken }).value();
  if (!link) {
    return res.status(404).json({ message: 'Payment link not found.' });
  }

  const invoice = db.get('invoices').find({ id: link.invoiceId, businessId: link.businessId }).value();
  if (!invoice) {
    return res.status(404).json({ message: 'Invoice not found.' });
  }

  const creds = getRazorpayCredentials();
  if (!creds.enabled) {
    return res.status(503).json({ message: 'Razorpay credentials are not configured on the server.' });
  }

  const { razorpay_order_id, razorpay_payment_id, razorpay_signature, amount, method = 'Razorpay' } = req.body || {};
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ message: 'razorpay_order_id, razorpay_payment_id, and razorpay_signature are required.' });
  }

  const valid = verifyRazorpayPaymentSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature, creds.keySecret);
  if (!valid) {
    db.get('webhookLogs')
      .push({
        id: uuidv4(),
        eventId: razorpay_payment_id,
        businessId: link.businessId,
        invoiceId: invoice.id,
        linkToken: link.linkToken,
        provider: 'razorpay_checkout',
        event: 'payment.verify_failed',
        amount: Number(amount) || 0,
        signatureValid: false,
        status: 'REJECTED_SIGNATURE',
        message: 'Public Razorpay HMAC-SHA256 payment signature verification failed.',
        gatewayRef: razorpay_payment_id,
        receivedAt: new Date().toISOString()
      })
      .write();
    return res.status(401).json({ message: 'Invalid Razorpay payment signature.' });
  }

  const alreadyProcessed = db.get('webhookLogs').find({ eventId: razorpay_payment_id, status: 'PROCESSED' }).value();
  if (alreadyProcessed) {
    return res.json({ verified: true, duplicate: true, invoice, log: alreadyProcessed });
  }

  const { invoice: updatedInvoice, log } = applyVerifiedPaymentToInvoice({
    invoice,
    rawAmount: Number(amount) || Number(invoice.balance),
    method,
    gatewayRef: razorpay_payment_id,
    eventId: razorpay_payment_id,
    linkRecord: link,
    provider: 'razorpay_checkout',
    eventType: 'payment.verified',
    notePrefix: `Razorpay (${razorpay_order_id})`
  });

  return res.json({ verified: true, duplicate: false, invoice: updatedInvoice, log });
});

// POST /api/payments/public/:linkToken/checkout - test-mode customer checkout dispatching a signed webhook
router.post('/public/:linkToken/checkout', (req, res) => {
  if (!isDemoCheckoutEnabled()) {
    return res.status(403).json({
      message: 'Demo self-checkout is disabled in production. Please complete payment via Razorpay or scan the store UPI QR.'
    });
  }
  const link = db.get('paymentLinks').find({ linkToken: req.params.linkToken }).value();
  if (!link) {
    return res.status(404).json({ message: 'Payment link not found.' });
  }

  const invoice = db.get('invoices').find({ id: link.invoiceId, businessId: link.businessId }).value();
  if (!invoice) {
    return res.status(404).json({ message: 'Invoice not found.' });
  }

  if (Number(invoice.balance) <= 0) {
    return res.status(400).json({ message: 'This invoice has already been paid in full.' });
  }

  const { method = 'UPI', amount } = req.body || {};
  const payAmount = amount && Number(amount) > 0 ? Math.min(Number(amount), Number(invoice.balance)) : Number(invoice.balance);

  const eventPayload = JSON.stringify({
    eventId: `evt_${uuidv4().slice(0, 12)}`,
    event: 'payment.captured',
    linkToken: link.linkToken,
    invoiceId: invoice.id,
    businessId: invoice.businessId,
    amount: payAmount,
    method,
    gatewayRef: `PAY-${Math.random().toString(36).slice(2, 8).toUpperCase()}`
  });

  const signature = signPayload(eventPayload);
  const result = processWebhookEvent(eventPayload, signature, 'hosted_checkout');
  return res.status(result.httpStatus).json(result.body);
});

// POST /api/payments/webhook - verified, idempotent payment webhook receiver
router.post('/webhook', (req, res) => {
  const rawBody = req.rawBody || JSON.stringify(req.body || {});
  const signature = req.headers['x-bizmanager-signature'] || req.headers['x-razorpay-signature'];
  const source = req.headers['x-razorpay-signature'] ? 'razorpay' : 'webhook';
  const result = processWebhookEvent(rawBody, signature, source);
  return res.status(result.httpStatus).json(result.body);
});

module.exports = router;
