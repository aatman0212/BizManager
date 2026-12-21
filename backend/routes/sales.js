const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { syncInvoice, syncStockLog, syncProduct, deleteFromMySQL } = require('../mysql_sync');
const { requireRole } = require('../middleware/auth');

const router = express.Router();

function actorFromReq(req) {
  return {
    userId: req.user?.userId || null,
    name: req.user?.userName || req.user?.email || 'Owner',
    role: req.user?.role || 'OWNER'
  };
}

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

// Helper to generate Invoice Number (e.g. INV-20260826-0001)
function generateInvoiceNumber(businessId, prefix = 'INV') {
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const dd = String(today.getDate()).padStart(2, '0');
  const dateStr = `${yyyy}${mm}${dd}`;

  const invoices = db.get('invoices').filter({ businessId }).value() || [];
  const todayInvoices = invoices.filter(inv => inv.invoiceNumber && inv.invoiceNumber.includes(dateStr));
  const seq = String(todayInvoices.length + 1).padStart(4, '0');
  return `${prefix || 'INV'}-${dateStr}-${seq}`;
}

// GET /api/sales/invoices - list invoices with filters
router.get('/invoices', (req, res) => {
  const businessId = req.user.businessId;
  const { status, search, customerId, startDate, endDate } = req.query;

  let invoices = db.get('invoices').filter({ businessId }).value() || [];

  if (customerId) {
    invoices = invoices.filter(inv => inv.customerId === customerId);
  }

  if (status && status !== 'ALL') {
    invoices = invoices.filter(inv => inv.status?.toUpperCase() === status.toUpperCase());
  }

  if (startDate) {
    invoices = invoices.filter(inv => new Date(inv.date) >= new Date(startDate));
  }

  if (endDate) {
    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);
    invoices = invoices.filter(inv => new Date(inv.date) <= end);
  }

  if (search) {
    const s = search.toLowerCase();
    invoices = invoices.filter(
      inv =>
        (inv.invoiceNumber && inv.invoiceNumber.toLowerCase().includes(s)) ||
        (inv.customerName && inv.customerName.toLowerCase().includes(s)) ||
        (inv.customerPhone && inv.customerPhone.includes(s)) ||
        (Array.isArray(inv.items) &&
          inv.items.some(
            it =>
              (it.productName && it.productName.toLowerCase().includes(s)) ||
              (it.imei && it.imei.toLowerCase().includes(s)) ||
              (it.variant && it.variant.toLowerCase().includes(s)) ||
              (it.color && it.color.toLowerCase().includes(s))
          ))
    );
  }

  // Sort by date descending
  invoices.sort((a, b) => new Date(b.date) - new Date(a.date));

  res.json(invoices);
});

// GET /api/sales - legacy alias for invoices
router.get('/', (req, res) => {
  const businessId = req.user.businessId;
  let invoices = db.get('invoices').filter({ businessId }).value() || [];
  invoices.sort((a, b) => new Date(b.date) - new Date(a.date));
  res.json(invoices);
});

// GET /api/sales/invoice/:id
router.get('/invoice/:id', (req, res) => {
  const businessId = req.user.businessId;
  const invoice = db.get('invoices').find({ id: req.params.id, businessId }).value();
  if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });
  res.json(invoice);
});

// POST /api/sales/invoice - create multi-item invoice / sale
router.post('/invoice', (req, res) => {
  const businessId = req.user.businessId;
  const business = db.get('businesses').find({ id: businessId }).value();

  const {
    customerId,
    customerName,
    customerPhone,
    customerAddress,
    customerGstin,
    items,
    subtotal,
    discountTotal,
    taxTotal,
    taxRate,
    grandTotal,
    amountPaid,
    paymentMethod,
    emi,
    notes,
    date,
    dueDate
  } = req.body;

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ message: 'At least one item is required in the invoice.' });
  }

  // Verify and find customer if customerId provided
  let custName = customerName || 'Walk-in Customer';
  let custPhone = customerPhone || '';
  let custAddress = customerAddress || '';
  let custGstin = customerGstin || '';

  if (customerId && customerId !== 'WALK_IN') {
    const cust = db.get('customers').find({ id: customerId, businessId }).value();
    if (cust) {
      custName = cust.name;
      custPhone = cust.phone;
      custAddress = cust.address || '';
      custGstin = cust.gstin || '';
    }
  }

  // 1. Stock & Pricing Validation for all items (never trust client-submitted totals)
  const products = db.get('products').filter({ businessId }).value() || [];
  const stockErrors = [];
  const isCashier = req.user?.role === 'CASHIER';
  const isElectronics = isElectronicsBusiness(business);
  const normalizedItems = [];

  for (const item of items) {
    const qty = Number(item.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      return res.status(400).json({ message: `Invalid quantity for "${item.productName || 'item'}".` });
    }

    const itemDiscPct = Number(item.discount || 0);
    if (!Number.isFinite(itemDiscPct) || itemDiscPct < 0 || itemDiscPct > 100) {
      return res.status(400).json({ message: 'Item discount must be between 0% and 100%.' });
    }

    const itemImei = String(item.imei || item.serialNumber || '').trim().slice(0, 200);
    const itemVariant = item.variant !== undefined ? String(item.variant).trim().slice(0, 100) : '';
    const itemColor = item.color !== undefined ? String(item.color).trim().slice(0, 64) : '';

    if (item.productId) {
      const prod = products.find(p => p.id === item.productId);
      if (!prod) {
        stockErrors.push(`Product "${item.productName || 'Unknown'}" not found.`);
        continue;
      }
      if (qty > prod.quantity) {
        stockErrors.push(
          `Insufficient stock for "${prod.name}". Requested: ${qty}, Available: ${prod.quantity}.`
        );
        continue;
      }

      // Cashiers always bill at catalog price; Owners/Managers may override only with non-negative price
      const catalogPrice = Number(prod.price || 0);
      const clientPrice = item.unitPrice !== undefined ? Number(item.unitPrice) : catalogPrice;
      if (!isCashier && (!Number.isFinite(clientPrice) || clientPrice < 0)) {
        return res.status(400).json({ message: `Invalid unit price for "${prod.name}".` });
      }
      const resolvedUnitPrice = isCashier ? catalogPrice : clientPrice;
      const lineTotal = Number((qty * resolvedUnitPrice * (1 - itemDiscPct / 100)).toFixed(2));

      normalizedItems.push({
        productId: prod.id,
        productName: prod.name,
        variant: itemVariant || prod.variant || '',
        color: itemColor || prod.color || '',
        imei: itemImei,
        sku: prod.sku || '',
        quantity: qty,
        unitPrice: resolvedUnitPrice,
        discount: itemDiscPct,
        taxRate: Number(taxRate || 0),
        total: lineTotal
      });
    } else {
      // Allow unlisted IMEI/Serial electronics items for the electronics account; block ad-hoc cashier bypass elsewhere
      if (isCashier && !(isElectronics && itemImei)) {
        return res.status(403).json({ message: 'Cashiers must select products from the inventory catalog.' });
      }
      const clientPrice = Number(item.unitPrice || 0);
      if (!Number.isFinite(clientPrice) || clientPrice <= 0) {
        return res.status(400).json({ message: `Invalid unit price for "${item.productName || 'item'}".` });
      }
      const lineTotal = Number((qty * clientPrice * (1 - itemDiscPct / 100)).toFixed(2));
      normalizedItems.push({
        productId: null,
        productName: String(item.productName || 'Custom Item').trim().slice(0, 200),
        variant: itemVariant,
        color: itemColor,
        imei: itemImei,
        sku: String(item.sku || '').slice(0, 64),
        quantity: qty,
        unitPrice: clientPrice,
        discount: itemDiscPct,
        taxRate: Number(taxRate || 0),
        total: lineTotal
      });
    }
  }

  if (stockErrors.length > 0) {
    return res.status(400).json({ message: stockErrors.join(' ') });
  }

  // Recompute subtotal, discount, tax, grandTotal, and balance strictly server-side
  const rawCartTotal = normalizedItems.reduce((sum, it) => sum + it.total, 0);
  const reqDiscount = Number(discountTotal || 0);
  if (!Number.isFinite(reqDiscount) || reqDiscount < 0) {
    return res.status(400).json({ message: 'Discount cannot be negative.' });
  }
  const calculatedDiscount = Number(Math.min(rawCartTotal, reqDiscount).toFixed(2));
  const postDiscountTotal = Math.max(0, Number((rawCartTotal - calculatedDiscount).toFixed(2)));

  const rateNum = Number(taxRate || 0);
  if (!Number.isFinite(rateNum) || rateNum < 0 || rateNum > 100) {
    return res.status(400).json({ message: 'Tax rate must be between 0% and 100%.' });
  }
  const resolvedTaxMode = req.body.taxMode === 'exclusive' ? 'exclusive' : 'inclusive';

  let calculatedSubtotal;
  let calculatedTax;
  let calculatedGrandTotal;

  if (resolvedTaxMode === 'inclusive' && rateNum > 0) {
    calculatedGrandTotal = postDiscountTotal;
    calculatedSubtotal = Number((postDiscountTotal / (1 + rateNum / 100)).toFixed(2));
    calculatedTax = Number((calculatedGrandTotal - calculatedSubtotal).toFixed(2));
  } else {
    calculatedSubtotal = postDiscountTotal;
    calculatedTax = Number(((postDiscountTotal * rateNum) / 100).toFixed(2));
    calculatedGrandTotal = Number((calculatedSubtotal + calculatedTax).toFixed(2));
  }

  let normalizedEmi = null;
  if (emi && emi.isEmi) {
    const financeCompany = String(emi.financeCompany || '').trim().slice(0, 64);
    if (!financeCompany) {
      return res.status(400).json({ message: 'Please select a finance company for EMI billing.' });
    }
    const downPaymentVal = Number(emi.downPayment ?? amountPaid ?? 0);
    const emiAmountVal = Number(emi.emiAmount || 0);
    const tenureMonthsVal = Math.round(Number(emi.tenureMonths || 0));
    if (!Number.isFinite(downPaymentVal) || downPaymentVal < 0) {
      return res.status(400).json({ message: 'Down payment cannot be negative.' });
    }
    if (!Number.isFinite(emiAmountVal) || emiAmountVal < 0) {
      return res.status(400).json({ message: 'Monthly EMI amount cannot be negative.' });
    }
    if (!Number.isFinite(tenureMonthsVal) || tenureMonthsVal < 0) {
      return res.status(400).json({ message: 'EMI tenure months cannot be negative.' });
    }
    const cleanDownPayment = Number(Math.min(downPaymentVal, calculatedGrandTotal).toFixed(2));
    const financedAmount = Number(Math.max(0, calculatedGrandTotal - cleanDownPayment).toFixed(2));
    normalizedEmi = {
      isEmi: true,
      financeCompany,
      downPayment: cleanDownPayment,
      downPaymentPaid: 0,
      financedAmount,
      emiAmount: Number(emiAmountVal.toFixed(2)),
      tenureMonths: tenureMonthsVal,
      disbursed: false,
      disbursementAmount: 0,
      disbursementDate: null,
      disbursementRef: '',
      disbursementNotes: '',
      dealerDeduction: 0
    };
  }

  const reqPaid = normalizedEmi && amountPaid === undefined ? normalizedEmi.downPayment : Number(amountPaid || 0);
  if (!Number.isFinite(reqPaid) || reqPaid < 0) {
    return res.status(400).json({ message: 'Amount paid cannot be negative.' });
  }
  const paidCap = normalizedEmi ? normalizedEmi.downPayment : calculatedGrandTotal;
  const paid = Number(Math.min(reqPaid, paidCap).toFixed(2));
  if (normalizedEmi) {
    normalizedEmi.downPaymentPaid = paid;
  }
  // For EMI bills, customer due is only any unpaid portion of the Down Payment (financed amount comes from the finance company)
  const balance = normalizedEmi
    ? Number(Math.max(0, normalizedEmi.downPayment - paid).toFixed(2))
    : Math.max(0, Number((calculatedGrandTotal - paid).toFixed(2)));

  let status = 'UNPAID';
  if (balance === 0 && (calculatedGrandTotal > 0 || normalizedEmi)) {
    status = 'PAID';
  } else if (paid > 0) {
    status = 'PARTIAL';
  }

  const invoiceNumber = generateInvoiceNumber(businessId, business?.invoicePrefix || 'INV');
  const invoiceDate = date || new Date().toISOString();

  const paymentHistory = [];
  if (paid > 0) {
    paymentHistory.push({
      id: uuidv4(),
      amount: paid,
      method: paymentMethod || 'Cash',
      notes: normalizedEmi
        ? `Down payment at billing (${normalizedEmi.financeCompany} EMI)`
        : 'Initial payment at billing',
      date: invoiceDate
    });
  }

  const newInvoice = {
    id: uuidv4(),
    invoiceNumber,
    businessId,
    customerId: customerId || 'WALK_IN',
    customerName: custName,
    customerPhone: custPhone,
    customerAddress: custAddress,
    customerGstin: custGstin,
    items: normalizedItems,
    subtotal: calculatedSubtotal,
    discountTotal: calculatedDiscount,
    taxTotal: calculatedTax,
    taxRate: rateNum,
    taxMode: resolvedTaxMode,
    grandTotal: calculatedGrandTotal,
    amountPaid: paid,
    balance,
    paymentMethod: paymentMethod || 'Cash',
    cashAmount: Number(req.body.cashAmount || 0),
    upiAmount: Number(req.body.upiAmount || 0),
    cardAmount: Number(req.body.cardAmount || 0),
    status,
    emi: normalizedEmi,
    notes: notes || (business?.invoiceNotes || 'Thank you for your business!'),
    date: invoiceDate,
    dueDate: dueDate || null,
    createdBy: actorFromReq(req),
    paymentHistory
  };

  // 2. Decrement product stock & remove sold IMEI/serials & create stock movement audit log
  for (const item of normalizedItems) {
    if (item.productId) {
      const prod = db.get('products').find({ id: item.productId, businessId }).value();
      if (prod) {
        const prevQty = prod.quantity;
        const newQty = Math.max(0, prevQty - Number(item.quantity));
        const existingSerials = Array.isArray(prod.serialNumbers) ? prod.serialNumbers : [];
        let updatedSerials = existingSerials;
        if (item.imei && existingSerials.length > 0) {
          const soldTokens = new Set(
            item.imei
              .split(/[\s,]+/)
              .map((t) => t.trim().toLowerCase())
              .filter(Boolean)
          );
          updatedSerials = existingSerials.filter((sn) => !soldTokens.has(String(sn).trim().toLowerCase()));
        }

        db.get('products')
          .find({ id: item.productId, businessId })
          .assign({ quantity: newQty, serialNumbers: updatedSerials })
          .write();

        const updatedProd = db.get('products').find({ id: item.productId, businessId }).value();
        syncProduct(updatedProd);

        const saleLog = {
          id: uuidv4(),
          businessId,
          productId: prod.id,
          productName: prod.name,
          type: 'SALE',
          quantity: -Number(item.quantity),
          previousQuantity: prevQty,
          newQuantity: newQty,
          reason: item.imei ? `Invoice #${invoiceNumber} (IMEI/SN: ${item.imei})` : `Invoice #${invoiceNumber}`,
          createdBy: actorFromReq(req),
          date: invoiceDate
        };

        db.get('stockLogs').push(saleLog).write();
        syncStockLog(saleLog);
      }
    }
  }

  // 3. Save invoice
  db.get('invoices').push(newInvoice).write();
  syncInvoice(newInvoice);

  res.status(201).json(newInvoice);
});

// PUT /api/sales/invoice/:id/pay - record payment against invoice balance
router.put('/invoice/:id/pay', (req, res) => {
  const businessId = req.user.businessId;
  const invoice = db.get('invoices').find({ id: req.params.id, businessId }).value();
  if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });

  const { amount, method, notes } = req.body;
  const payAmount = Number(amount);
  if (!payAmount || payAmount <= 0) {
    return res.status(400).json({ message: 'Please provide a valid payment amount.' });
  }

  if (invoice.balance <= 0) {
    return res.status(400).json({ message: 'This invoice is already fully paid.' });
  }

  const actualPay = Number(Math.min(payAmount, invoice.balance).toFixed(2));
  const newAmountPaid = Number((Number(invoice.amountPaid || 0) + actualPay).toFixed(2));
  const newBalance = Number(Math.max(0, Number(invoice.balance || 0) - actualPay).toFixed(2));
  const newStatus = newBalance === 0 ? 'PAID' : 'PARTIAL';
  const updatedEmi = invoice.emi?.isEmi
    ? {
        ...invoice.emi,
        downPaymentPaid: Number(
          Math.min(
            Number(invoice.emi.downPayment || 0),
            Number(invoice.emi.downPaymentPaid ?? invoice.amountPaid ?? 0) + actualPay
          ).toFixed(2)
        )
      }
    : invoice.emi;

  const paymentRecord = {
    id: uuidv4(),
    amount: actualPay,
    method: method || 'Cash',
    notes: notes || (invoice.emi?.isEmi ? 'Down payment balance' : 'Balance payment'),
    date: new Date().toISOString()
  };

  const updatedHistory = [...(invoice.paymentHistory || []), paymentRecord];

  db.get('invoices')
    .find({ id: req.params.id, businessId })
    .assign({
      amountPaid: newAmountPaid,
      balance: newBalance,
      status: newStatus,
      ...(invoice.emi?.isEmi ? { emi: updatedEmi } : {}),
      paymentHistory: updatedHistory
    })
    .write();

  const updatedInvoice = db.get('invoices').find({ id: req.params.id, businessId }).value();
  syncInvoice(updatedInvoice);
  res.json(updatedInvoice);
});

// PUT /api/sales/invoice/:id/disbursement - record finance disbursement afterwards for EMI invoices (OWNER or MANAGER)
router.put('/invoice/:id/disbursement', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const invoice = db.get('invoices').find({ id: req.params.id, businessId }).value();
  if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });
  if (!invoice.emi || !invoice.emi.isEmi) {
    return res.status(400).json({ message: 'This invoice is not marked as an EMI sale.' });
  }
  if (invoice.emi.disbursed) {
    return res.status(400).json({ message: 'Disbursement has already been recorded for this EMI invoice.' });
  }

  const { amount, date: disbDate, reference = '', notes = '', markSettled = true } = req.body || {};
  const disbAmt = Number(amount);
  if (!Number.isFinite(disbAmt) || disbAmt <= 0) {
    return res.status(400).json({ message: 'Please enter a valid positive disbursement amount.' });
  }

  const financedExpected = Number(
    (
      invoice.emi.financedAmount ??
      Math.max(0, Number(invoice.grandTotal || 0) - Number(invoice.emi.downPayment || 0))
    ).toFixed(2)
  );
  const appliedPayment = Number(Math.min(disbAmt, financedExpected).toFixed(2));
  const newAmountPaid = Number(
    Math.min(Number(invoice.grandTotal || 0), Number(invoice.amountPaid || 0) + appliedPayment).toFixed(2)
  );
  const dealerDeduction = markSettled
    ? Number(Math.max(0, financedExpected - appliedPayment).toFixed(2))
    : 0;
  // Preserve customer Down Payment due (balance only reflects unpaid Down Payment on EMI sales)
  const remainingCustomerDue = Number(Math.max(0, Number(invoice.balance || 0)).toFixed(2));
  const newStatus = remainingCustomerDue === 0 ? 'PAID' : (newAmountPaid > 0 ? 'PARTIAL' : 'UNPAID');

  const cleanRef = String(reference || '').trim().slice(0, 100);
  const cleanNotes = String(notes || '').trim().slice(0, 200);
  const recordedAt = disbDate ? new Date(disbDate).toISOString() : new Date().toISOString();

  const paymentRecord = {
    id: uuidv4(),
    amount: appliedPayment,
    method: `Finance Disbursement (${invoice.emi.financeCompany})`,
    notes: [
      cleanRef ? `Ref: ${cleanRef}` : '',
      dealerDeduction > 0 ? `Finance deduction/fee: ₹${dealerDeduction}` : '',
      cleanNotes
    ]
      .filter(Boolean)
      .join(' • ') || `${invoice.emi.financeCompany} EMI disbursement`,
    date: recordedAt
  };

  const updatedEmi = {
    ...invoice.emi,
    financedAmount: financedExpected,
    disbursed: true,
    disbursementAmount: Number(disbAmt.toFixed(2)),
    disbursementDate: recordedAt,
    disbursementRef: cleanRef,
    disbursementNotes: cleanNotes,
    dealerDeduction
  };

  db.get('invoices')
    .find({ id: req.params.id, businessId })
    .assign({
      amountPaid: newAmountPaid,
      balance: remainingCustomerDue,
      status: newStatus,
      emi: updatedEmi,
      paymentHistory: [...(invoice.paymentHistory || []), paymentRecord]
    })
    .write();

  const updatedInvoice = db.get('invoices').find({ id: req.params.id, businessId }).value();
  syncInvoice(updatedInvoice);
  res.json(updatedInvoice);
});

// POST /api/sales/invoice/:id/return - process partial or full sales return / credit note (OWNER or MANAGER)
router.post('/invoice/:id/return', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const invoice = db.get('invoices').find({ id: req.params.id, businessId }).value();
  if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });

  const { items: returnItems = [], reason = 'Customer return', refundMethod = 'Cash' } = req.body || {};
  if (!Array.isArray(returnItems) || returnItems.length === 0) {
    return res.status(400).json({ message: 'Select at least one item and quantity to return.' });
  }

  // Track already-returned quantities per item key
  const alreadyReturnedMap = {};
  (invoice.returns || []).forEach((ret) => {
    (ret.items || []).forEach((it) => {
      const k = it.productId || `name:${(it.productName || '').toLowerCase()}`;
      alreadyReturnedMap[k] = (alreadyReturnedMap[k] || 0) + Number(it.quantity || 0);
    });
  });

  const validatedReturns = [];
  let rawReturnSum = 0;

  for (const reqItem of returnItems) {
    const qty = Number(reqItem.quantity || 0);
    if (qty <= 0) continue;

    const orig = (invoice.items || []).find(
      (it) =>
        (reqItem.productId && it.productId === reqItem.productId) ||
        (reqItem.productName && it.productName && it.productName.toLowerCase() === reqItem.productName.toLowerCase())
    );
    if (!orig) {
      return res.status(400).json({ message: `Item "${reqItem.productName || reqItem.productId}" not found on invoice.` });
    }

    const key = orig.productId || `name:${(orig.productName || '').toLowerCase()}`;
    const remainingReturnable = Number(orig.quantity || 0) - (alreadyReturnedMap[key] || 0);
    if (qty > remainingReturnable) {
      return res.status(400).json({
        message: `Cannot return ${qty} of "${orig.productName}" (only ${remainingReturnable} remaining returnable).`
      });
    }

    const effectiveUnitValue = Number(orig.total || Number(orig.quantity) * Number(orig.unitPrice || 0)) / Math.max(1, Number(orig.quantity || 1));
    const lineValue = Number((effectiveUnitValue * qty).toFixed(2));
    rawReturnSum += lineValue;
    alreadyReturnedMap[key] = (alreadyReturnedMap[key] || 0) + qty;

    validatedReturns.push({
      productId: orig.productId || null,
      productName: orig.productName,
      sku: orig.sku || '',
      quantity: qty,
      unitPrice: Number(orig.unitPrice || 0),
      lineValue
    });
  }

  if (validatedReturns.length === 0) {
    return res.status(400).json({ message: 'Please specify a positive return quantity.' });
  }

  const origItemsRawSum = (invoice.items || []).reduce(
    (s, it) => s + Number(it.total || Number(it.quantity) * Number(it.unitPrice || 0)),
    0
  );
  const ratio = origItemsRawSum > 0 ? Number(invoice.grandTotal || 0) / origItemsRawSum : 1;
  const remainingRefundable = Math.max(0, Number(invoice.grandTotal || 0) - Number(invoice.returnedTotal || 0));
  const creditAmount = Math.min(remainingRefundable, Number((rawReturnSum * ratio).toFixed(2)));

  const now = new Date().toISOString();
  const creditNoteNumber = `CN-${invoice.invoiceNumber}-${(invoice.returns?.length || 0) + 1}`;

  // Restore inventory & write RETURN stockLogs
  for (const retItem of validatedReturns) {
    if (retItem.productId) {
      const prod = db.get('products').find({ id: retItem.productId, businessId }).value();
      if (prod) {
        const prevQty = Number(prod.quantity || 0);
        const newQty = prevQty + retItem.quantity;
        db.get('products').find({ id: prod.id, businessId }).assign({ quantity: newQty }).write();
        syncProduct(db.get('products').find({ id: prod.id, businessId }).value());

        const retLog = {
          id: uuidv4(),
          businessId,
          productId: prod.id,
          productName: prod.name,
          type: 'RETURN',
          quantity: retItem.quantity,
          previousQuantity: prevQty,
          newQuantity: newQty,
          reason: `${creditNoteNumber}: ${reason}`,
          createdBy: actorFromReq(req),
          date: now
        };
        db.get('stockLogs').push(retLog).write();
        syncStockLog(retLog);
      }
    }
  }

  // Adjust pending balance first, then net amountPaid if cash/UPI refund needed
  const currentBalance = Number(invoice.balance || 0);
  const appliedToBalance = Math.min(currentBalance, creditAmount);
  const refundAmount = Number(Math.max(0, creditAmount - appliedToBalance).toFixed(2));
  const newBalance = Number(Math.max(0, currentBalance - appliedToBalance).toFixed(2));
  const newAmountPaid = Number(Math.max(0, Number(invoice.amountPaid || 0) - refundAmount).toFixed(2));
  const newReturnedTotal = Number((Number(invoice.returnedTotal || 0) + creditAmount).toFixed(2));

  const allItemsReturned = (invoice.items || []).every((orig) => {
    const k = orig.productId || `name:${(orig.productName || '').toLowerCase()}`;
    return (alreadyReturnedMap[k] || 0) >= Number(orig.quantity || 0);
  });
  const newStatus = allItemsReturned ? 'RETURNED' : 'PARTIAL_RETURN';

  const creditNote = {
    id: uuidv4(),
    creditNoteNumber,
    date: now,
    items: validatedReturns,
    amount: creditAmount,
    appliedToBalance,
    refundAmount,
    refundMethod,
    reason,
    createdBy: actorFromReq(req)
  };

  const updatedHistory = [...(invoice.paymentHistory || [])];
  if (refundAmount > 0) {
    updatedHistory.push({
      id: uuidv4(),
      amount: -refundAmount,
      method: refundMethod,
      notes: `Refund (${creditNoteNumber}): ${reason}`,
      date: now
    });
  }

  db.get('invoices')
    .find({ id: invoice.id, businessId })
    .assign({
      returns: [...(invoice.returns || []), creditNote],
      returnedTotal: newReturnedTotal,
      amountPaid: newAmountPaid,
      balance: newBalance,
      status: newStatus,
      paymentHistory: updatedHistory
    })
    .write();

  const updatedInvoice = db.get('invoices').find({ id: invoice.id, businessId }).value();
  syncInvoice(updatedInvoice);
  res.json({ creditNote, invoice: updatedInvoice });
});

// DELETE /api/sales/invoice/:id - cancel/delete invoice & restore stock (OWNER or MANAGER)
router.delete('/invoice/:id', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const invoice = db.get('invoices').find({ id: req.params.id, businessId }).value();
  if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });

  // Restore inventory stock
  if (invoice.items && Array.isArray(invoice.items)) {
    for (const item of invoice.items) {
      if (item.productId) {
        const prod = db.get('products').find({ id: item.productId, businessId }).value();
        if (prod) {
          const prevQty = prod.quantity;
          const newQty = prevQty + Number(item.quantity);
          db.get('products')
            .find({ id: item.productId, businessId })
            .assign({ quantity: newQty })
            .write();

          const restoredProd = db.get('products').find({ id: item.productId, businessId }).value();
          syncProduct(restoredProd);

          db.get('stockLogs').push({
            id: uuidv4(),
            businessId,
            productId: prod.id,
            productName: prod.name,
            type: 'RESTORE',
            quantity: Number(item.quantity),
            previousQuantity: prevQty,
            newQuantity: newQty,
            reason: `Cancelled Invoice #${invoice.invoiceNumber}`,
            createdBy: actorFromReq(req),
            date: new Date().toISOString()
          }).write();
        }
      }
    }
  }

  db.get('invoices').remove({ id: req.params.id, businessId }).write();
  res.json({ message: 'Invoice deleted and stock restored.' });
});

// GET /api/sales/dashboard/stats - rich analytics & alerts
router.get('/dashboard/stats', (req, res) => {
  const businessId = req.user.businessId;
  const business = db.get('businesses').find({ id: businessId }).value();
  const invoices = db.get('invoices').filter({ businessId }).value() || [];
  const customers = db.get('customers').filter({ businessId }).value() || [];
  const products = db.get('products').filter({ businessId }).value() || [];

  // Totals (net of returns)
  const totalRevenue = invoices.reduce((sum, inv) => sum + (Number(inv.amountPaid) || 0), 0);
  const totalBilled = invoices.reduce((sum, inv) => sum + Math.max(0, (Number(inv.grandTotal) || 0) - (Number(inv.returnedTotal) || 0)), 0);
  const totalPending = invoices.reduce((sum, inv) => sum + (Number(inv.balance) || 0), 0);

  // Today's metrics
  const todayStr = new Date().toISOString().split('T')[0];
  const todayInvoices = invoices.filter(inv => inv.date && inv.date.startsWith(todayStr));
  const todaySales = todayInvoices.reduce((sum, inv) => sum + Math.max(0, (Number(inv.grandTotal) || 0) - (Number(inv.returnedTotal) || 0)), 0);
  const todayRevenue = todayInvoices.reduce((sum, inv) => sum + (Number(inv.amountPaid) || 0), 0);

  // Low stock products list
  const disableLowStockAlerts = isLowStockAlertsDisabled(business);
  const lowStockProducts = disableLowStockAlerts
    ? []
    : products.filter(p => Number(p.quantity) <= Number(p.lowStockThreshold || 5));
  const lowStockCount = lowStockProducts.length;

  // Expiring / expired products (within 30 days)
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const expiringProducts = products
    .filter(p => p.expiryDate)
    .map(p => {
      const exp = new Date(p.expiryDate);
      exp.setHours(0, 0, 0, 0);
      const daysToExpiry = Math.ceil((exp.getTime() - todayStart.getTime()) / (1000 * 60 * 60 * 24));
      return {
        id: p.id,
        name: p.name,
        batchNo: p.batchNo || '',
        expiryDate: p.expiryDate,
        quantity: p.quantity,
        unit: p.unit || 'pcs',
        daysToExpiry,
        expiryStatus: daysToExpiry < 0 ? 'EXPIRED' : 'EXPIRING_SOON'
      };
    })
    .filter(p => p.daysToExpiry <= 30)
    .sort((a, b) => a.daysToExpiry - b.daysToExpiry);

  // Inventory total value
  const totalInventoryValue = products.reduce((sum, p) => sum + (Number(p.quantity) * Number(p.price || 0)), 0);

  // Sales by Date (last 30 days)
  const salesByDate = {};
  invoices.forEach(inv => {
    if (inv.date) {
      const day = inv.date.split('T')[0];
      salesByDate[day] = (salesByDate[day] || 0) + (Number(inv.grandTotal) || 0);
    }
  });

  // Top selling products by quantity & revenue
  const productTotals = {};
  invoices.forEach(inv => {
    if (inv.items && Array.isArray(inv.items)) {
      inv.items.forEach(it => {
        const name = it.productName || 'Unknown';
        if (!productTotals[name]) {
          productTotals[name] = { qty: 0, revenue: 0 };
        }
        productTotals[name].qty += Number(it.quantity || 0);
        productTotals[name].revenue += Number(it.total || 0);
      });
    }
  });

  const topProducts = Object.entries(productTotals)
    .map(([name, data]) => ({ name, qty: data.qty, revenue: data.revenue }))
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 5);

  // Recent invoices
  const recentInvoices = invoices
    .slice()
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .slice(0, 7);

  const isCashier = req.user.role === 'CASHIER';

  res.json({
    totalRevenue: isCashier ? 0 : totalRevenue,
    totalBilled: isCashier ? 0 : totalBilled,
    totalPending: isCashier ? 0 : totalPending,
    todaySales,
    todayRevenue,
    totalCustomers: customers.length,
    totalProducts: products.length,
    totalInvoices: invoices.length,
    totalInventoryValue: isCashier ? 0 : totalInventoryValue,
    disableLowStockAlerts,
    lowStockCount,
    lowStockProducts: lowStockProducts.slice(0, 10),
    expiringCount: expiringProducts.length,
    expiringProducts: expiringProducts.slice(0, 10),
    salesByDate: isCashier ? {} : salesByDate,
    topProducts,
    recentInvoices
  });
});

module.exports = router;
