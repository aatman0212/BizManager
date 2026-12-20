const low = require('lowdb');
const FileSync = require('lowdb/adapters/FileSync');
const fs = require('fs');
const path = require('path');

const dbPath = process.env.BIZMANAGER_DB_PATH || path.join(__dirname, 'db.json');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const DEFAULT_COLLECTIONS = {
  businesses: [], // { id, businessName, ownerName, email, password, mobile, address, gstin, currency, upiId, thermalPrintWidth, invoicePrefix, invoiceNotes, smsConfig, createdAt }
  users: [],      // { id, businessId, name, email, password, role: 'OWNER'|'MANAGER'|'CASHIER', active, createdAt }
  customers: [],  // { id, businessId, name, phone, email, address, gstin, notes, createdAt }
  products: [],   // { id, businessId, name, sku, category, unit, costPrice, price, quantity, lowStockThreshold, batchNo, expiryDate, createdAt }
  invoices: [],   // { id, invoiceNumber, businessId, customerId, customerName, customerPhone, items, subtotal, discountTotal, taxTotal, grandTotal, amountPaid, balance, paymentMethod, cashAmount, upiAmount, cardAmount, status, notes, date, dueDate, paymentHistory }
  sales: [],      // legacy sales compatibility
  stockLogs: [],  // { id, businessId, productId, productName, type, quantity, previousQuantity, newQuantity, reason, date }
  smsLogs: [],    // { id, businessId, customerId, customerName, phone, message, templateType, status, gateway, date }
  expenses: [],   // { id, businessId, title, category, amount, paymentMode, date, receiptNo, notes, createdAt }
  suppliers: [],  // { id, businessId, name, phone, email, address, gstin, totalPurchased, balancePayable, notes, createdAt }
  purchases: [],  // { id, businessId, purchaseNumber, supplierId, supplierName, date, items, subtotal, taxTotal, totalAmount, amountPaid, balanceDue, paymentMode, notes, createdAt }
  paymentLinks: [], // { id, linkToken, businessId, invoiceId, invoiceNumber, customerName, amount, provider, externalId, paymentUrl, status, createdBy, createdAt, paidAt }
  webhookLogs: [],  // { id, eventId, businessId, invoiceId, linkToken, provider, event, amount, signatureValid, status, message, gatewayRef, receivedAt }
  passwordResets: [] // { id, userId, businessId, tokenHash, expiresAt, used, usedAt, createdAt }
};

const adapter = new FileSync(dbPath);
const db = low(adapter);
db.defaults(JSON.parse(JSON.stringify(DEFAULT_COLLECTIONS))).write();

function parseMysqlConfig(env = process.env) {
  const rawUrl = String(env.MYSQL_URL || '').trim();
  if (rawUrl) {
    const parsed = new URL(rawUrl);
    let database = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')) || 'bizmanager';
    if (database.toLowerCase() === 'sys') {
      database = 'bizmanager';
    }
    const host = parsed.hostname;
    const sslParam = parsed.searchParams.get('ssl');
    const needsSsl =
      Boolean(sslParam) ||
      env.MYSQL_SSL === 'true' ||
      /tidbcloud\.com|aivencloud\.com|planetscale|psdb\.cloud/i.test(host);

    return {
      host,
      port: Number(parsed.port) || 3306,
      user: decodeURIComponent(parsed.username || ''),
      password: decodeURIComponent(parsed.password || ''),
      database,
      ssl: needsSsl ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined
    };
  }

  const host = String(env.MYSQL_HOST || '').trim();
  if (!host) return null;

  let database = String(env.MYSQL_DB || 'bizmanager').trim() || 'bizmanager';
  if (database.toLowerCase() === 'sys') {
    database = 'bizmanager';
  }
  const needsSsl =
    env.MYSQL_SSL === 'true' ||
    /tidbcloud\.com|aivencloud\.com|planetscale|psdb\.cloud/i.test(host);

  return {
    host,
    port: Number(env.MYSQL_PORT) || 3306,
    user: String(env.MYSQL_USER || 'root').trim(),
    password: String(env.MYSQL_PASSWORD || ''),
    database,
    ssl: needsSsl ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined
  };
}

let cloudPool = null;
let cloudEnabled = false;
let cloudDatabase = null;
const lastSerializedCols = new Map();
let activeFlushPromise = null;
let flushPending = false;

async function writeDirtyCollectionsToCloud() {
  if (!cloudPool || !cloudEnabled) return;

  const state = db.getState() || {};
  const keys = Object.keys(DEFAULT_COLLECTIONS);
  const changedRows = [];

  for (const key of keys) {
    const serialized = JSON.stringify(Array.isArray(state[key]) ? state[key] : []);
    if (lastSerializedCols.get(key) !== serialized) {
      changedRows.push({ key, serialized });
    }
  }

  if (changedRows.length === 0) return;

  const placeholders = changedRows.map(() => '(?, ?)').join(', ');
  const params = [];
  for (const row of changedRows) {
    params.push(`col:${row.key}`, row.serialized);
  }

  await cloudPool.query(
    `INSERT INTO bizmanager_state (id, payload) VALUES ${placeholders}
     ON DUPLICATE KEY UPDATE payload = VALUES(payload)`,
    params
  );

  for (const row of changedRows) {
    lastSerializedCols.set(row.key, row.serialized);
  }
}

async function flushCloudStore() {
  if (!cloudEnabled || !cloudPool) return;
  if (activeFlushPromise) {
    flushPending = true;
    await activeFlushPromise;
    return;
  }

  activeFlushPromise = (async () => {
    try {
      do {
        flushPending = false;
        await writeDirtyCollectionsToCloud();
      } while (flushPending);
    } catch (err) {
      console.error('[CLOUD DB] Failed to persist state:', err.message);
    } finally {
      activeFlushPromise = null;
    }
  })();

  await activeFlushPromise;
}

function scheduleCloudFlush() {
  if (!cloudEnabled || !cloudPool) return;
  flushCloudStore().catch((err) => {
    console.error('[CLOUD DB] Background sync error:', err.message);
  });
}

const originalWrite = db.write.bind(db);
db.write = function wrappedWrite(...args) {
  const result = originalWrite(...args);
  scheduleCloudFlush();
  return result;
};

async function initCloudStore() {
  if (process.env.NODE_ENV === 'test' && process.env.FORCE_CLOUD_DB_TEST !== 'true') {
    return false;
  }

  const cfg = parseMysqlConfig(process.env);
  if (!cfg) return false;

  const mysql = require('mysql2/promise');
  let bootstrapConn = null;
  try {
    bootstrapConn = await mysql.createConnection({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      ssl: cfg.ssl
    });
    await bootstrapConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${cfg.database.replace(/`/g, '')}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } catch (err) {
    // Some managed DB users cannot run CREATE DATABASE; continue if target DB already exists
    console.warn('[CLOUD DB] Database bootstrap note:', err.message);
  } finally {
    if (bootstrapConn) {
      await bootstrapConn.end().catch(() => {});
    }
  }

  cloudDatabase = cfg.database;
  cloudPool = mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    ssl: cfg.ssl,
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0
  });

  await cloudPool.query(`
    CREATE TABLE IF NOT EXISTS bizmanager_state (
      id VARCHAR(64) PRIMARY KEY,
      payload LONGTEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  const [rows] = await cloudPool.query(
    "SELECT id, payload FROM bizmanager_state WHERE id LIKE 'col:%'"
  );

  cloudEnabled = true;

  if (rows && rows.length > 0) {
    const hydrated = JSON.parse(JSON.stringify(DEFAULT_COLLECTIONS));
    for (const row of rows) {
      const colName = String(row.id || '').replace(/^col:/, '');
      if (Object.prototype.hasOwnProperty.call(DEFAULT_COLLECTIONS, colName)) {
        try {
          const parsed = JSON.parse(row.payload);
          hydrated[colName] = Array.isArray(parsed) ? parsed : [];
          lastSerializedCols.set(colName, row.payload);
        } catch {
          // Keep default empty collection if row JSON is malformed
        }
      }
    }
    db.setState(hydrated);
    originalWrite();
    console.log(`[CLOUD DB] Hydrated ${rows.length} collections from ${cfg.host}/${cloudDatabase}.`);
  } else {
    await flushCloudStore();
    console.log(`[CLOUD DB] Initialized empty cloud store at ${cfg.host}/${cloudDatabase}.`);
  }

  return true;
}

async function refreshCollectionsFromCloud(collections = ['products', 'stockLogs']) {
  if (!cloudEnabled || !cloudPool) return false;
  await flushCloudStore();

  const validKeys = collections.filter((k) => Object.prototype.hasOwnProperty.call(DEFAULT_COLLECTIONS, k));
  if (validKeys.length === 0) return false;

  const ids = validKeys.map((k) => `col:${k}`);
  const placeholders = ids.map(() => '?').join(', ');
  const [rows] = await cloudPool.query(
    `SELECT id, payload FROM bizmanager_state WHERE id IN (${placeholders})`,
    ids
  );

  if (rows && rows.length > 0) {
    const state = db.getState();
    for (const row of rows) {
      const colName = String(row.id || '').replace(/^col:/, '');
      if (Object.prototype.hasOwnProperty.call(DEFAULT_COLLECTIONS, colName)) {
        try {
          const parsed = JSON.parse(row.payload);
          state[colName] = Array.isArray(parsed) ? parsed : [];
          lastSerializedCols.set(colName, row.payload);
        } catch {
          // Ignore malformed JSON row
        }
      }
    }
    db.setState(state);
    originalWrite();
  }
  return true;
}

db.initCloudStore = initCloudStore;
db.flushCloudStore = flushCloudStore;
db.refreshCollectionsFromCloud = refreshCollectionsFromCloud;
db.parseMysqlConfig = parseMysqlConfig;
db.isCloudEnabled = () => cloudEnabled;

module.exports = db;
