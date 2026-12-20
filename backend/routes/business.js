const express = require('express');
const db = require('../db');
const { syncBusiness } = require('../mysql_sync');
const { requireRole } = require('../middleware/auth');

const router = express.Router();

function isElectronicsBusiness(business) {
  if (!business) return false;
  return (
    business.electronicsSerialMode === true ||
    String(business.email || '').trim().toLowerCase() === 'smartelectronics1@gmail.com'
  );
}

function isLowStockAlertsDisabled(business) {
  if (!business) return false;
  return (
    business.disableLowStockAlerts === true ||
    String(business.email || '').trim().toLowerCase() === 'rameshsatra18@gmail.com'
  );
}

// GET /api/business/profile - get current business details & settings
router.get('/profile', (req, res) => {
  const businessId = req.user.businessId;
  const business = db.get('businesses').find({ id: businessId }).value();

  if (!business) {
    return res.status(404).json({ message: 'Business not found.' });
  }

  const { password, ...safeData } = business;
  const isOwner = req.user.role === 'OWNER';
  res.json({
    id: safeData.id,
    businessName: safeData.businessName || 'My Business',
    ownerName: safeData.ownerName || '',
    email: safeData.email || '',
    mobile: safeData.mobile || '',
    address: safeData.address || '',
    gstin: safeData.gstin || '',
    currency: safeData.currency || '₹',
    upiId: safeData.upiId || '',
    thermalPrintWidth: safeData.thermalPrintWidth || '80mm',
    invoicePrefix: safeData.invoicePrefix || 'INV',
    invoiceNotes: safeData.invoiceNotes || 'Thank you for your business! Items once sold can be exchanged within 7 days.',
    electronicsSerialMode: isElectronicsBusiness(business),
    disableLowStockAlerts: isLowStockAlertsDisabled(business),
    // Hide third-party SMS credentials from non-owner staff
    smsConfig: isOwner
      ? safeData.smsConfig || {
          provider: 'simulator',
          twilioSid: '',
          twilioAuthToken: '',
          twilioFrom: '',
          fast2smsApiKey: '',
          senderId: 'BIZMAN'
        }
      : { provider: safeData.smsConfig?.provider || 'simulator' },
    createdAt: safeData.createdAt
  });
});

// PUT /api/business/profile - update business details (OWNER only)
router.put('/profile', requireRole('OWNER'), (req, res) => {
  const businessId = req.user.businessId;
  const business = db.get('businesses').find({ id: businessId }).value();

  if (!business) {
    return res.status(404).json({ message: 'Business not found.' });
  }

  const {
    businessName,
    ownerName,
    mobile,
    address,
    gstin,
    currency,
    upiId,
    thermalPrintWidth,
    invoicePrefix,
    invoiceNotes,
    smsConfig
  } = req.body;

  if (businessName !== undefined && (typeof businessName !== 'string' || !businessName.trim())) {
    return res.status(400).json({ message: 'Business name must be a non-empty string.' });
  }
  if (mobile !== undefined && (typeof mobile !== 'string' || !mobile.trim())) {
    return res.status(400).json({ message: 'Contact mobile must be a non-empty string.' });
  }

  const updatedFields = {};
  if (businessName !== undefined) updatedFields.businessName = businessName.trim().slice(0, 200);
  if (ownerName !== undefined) updatedFields.ownerName = String(ownerName).trim().slice(0, 200);
  if (mobile !== undefined) updatedFields.mobile = mobile.trim().slice(0, 32);
  if (address !== undefined) updatedFields.address = String(address).trim().slice(0, 400);
  if (gstin !== undefined) updatedFields.gstin = String(gstin).trim().toUpperCase().slice(0, 64);
  if (currency !== undefined) updatedFields.currency = String(currency).trim().slice(0, 16);
  if (upiId !== undefined) updatedFields.upiId = String(upiId).trim().slice(0, 128);
  if (thermalPrintWidth !== undefined) updatedFields.thermalPrintWidth = thermalPrintWidth === '58mm' ? '58mm' : '80mm';
  if (invoicePrefix !== undefined) updatedFields.invoicePrefix = String(invoicePrefix).trim().toUpperCase().slice(0, 32) || 'INV';
  if (invoiceNotes !== undefined) updatedFields.invoiceNotes = String(invoiceNotes).trim().slice(0, 1000);
  if (smsConfig !== undefined && typeof smsConfig === 'object' && !Array.isArray(smsConfig)) {
    updatedFields.smsConfig = {
      ...(business.smsConfig || {}),
      ...smsConfig
    };
  }

  db.get('businesses')
    .find({ id: businessId })
    .assign(updatedFields)
    .write();

  const updated = db.get('businesses').find({ id: businessId }).value();
  syncBusiness(updated);
  const { password, ...safeData } = updated;
  res.json(safeData);
});

// POST /api/business/reset-data - Reset all transactional & entity data for a clean start (OWNER only)
router.post('/reset-data', requireRole('OWNER'), async (req, res) => {
  try {
    const businessId = req.user.businessId;

    // Reset LowDB collections scoped to this business
    db.get('customers').remove({ businessId }).write();
    db.get('products').remove({ businessId }).write();
    db.get('invoices').remove({ businessId }).write();
    db.get('invoice_items').remove({ businessId }).write();
    db.get('suppliers').remove({ businessId }).write();
    db.get('purchase_orders').remove({ businessId }).write();
    db.get('purchase_items').remove({ businessId }).write();
    db.get('expenses').remove({ businessId }).write();
    db.get('stock_logs').remove({ businessId }).write();
    db.get('sms_logs').remove({ businessId }).write();
    db.get('sales').remove({ businessId }).write();

    // Reset MySQL tables
    try {
      const mysql = require('mysql2/promise');
      const conn = await mysql.createConnection({
        host: '127.0.0.1',
        user: 'root',
        password: '',
        database: 'bizmanager_db'
      });

      await conn.query('DELETE FROM invoice_items WHERE businessId = ?', [businessId]);
      await conn.query('DELETE FROM invoices WHERE businessId = ?', [businessId]);
      await conn.query('DELETE FROM purchase_items WHERE businessId = ?', [businessId]);
      await conn.query('DELETE FROM purchase_orders WHERE businessId = ?', [businessId]);
      await conn.query('DELETE FROM customers WHERE businessId = ?', [businessId]);
      await conn.query('DELETE FROM products WHERE businessId = ?', [businessId]);
      await conn.query('DELETE FROM suppliers WHERE businessId = ?', [businessId]);
      await conn.query('DELETE FROM expenses WHERE businessId = ?', [businessId]);
      await conn.query('DELETE FROM stock_logs WHERE businessId = ?', [businessId]);
      await conn.query('DELETE FROM sms_logs WHERE businessId = ?', [businessId]);

      await conn.end();
    } catch (sqlErr) {
      console.error('MySQL cleanup note:', sqlErr.message);
    }

    res.json({ message: 'Store data reset successfully. You now have a clean slate to set up your shop!' });
  } catch (err) {
    console.error('[BUSINESS RESET ERROR]', err);
    res.status(500).json({ message: 'Failed to reset store data.' });
  }
});

module.exports = router;
