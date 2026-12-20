const express = require('express');
const db = require('../db');
const { copilotRateLimiter } = require('../middleware/rateLimiters');

const router = express.Router();

function computeBusinessSnapshot(businessId) {
  const business = db.get('businesses').find({ id: businessId }).value() || {};
  const products = db.get('products').filter({ businessId }).value() || [];
  const invoices = db.get('invoices').filter({ businessId }).value() || [];
  const customers = db.get('customers').filter({ businessId }).value() || [];
  const expenses = db.get('expenses').filter({ businessId }).value() || [];
  const suppliers = db.get('suppliers').filter({ businessId }).value() || [];

  const currency = business.currency || '₹';
  const now = Date.now();
  const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
  const todayStr = new Date().toISOString().split('T')[0];

  // Aggregate product sales over last 30 days & all-time
  const prodStats30d = {};
  const prodStatsAll = {};

  const matchProduct = (item) =>
    products.find(
      (p) =>
        (item.productId && p.id === item.productId) ||
        (item.sku && p.sku && p.sku.toLowerCase() === item.sku.toLowerCase()) ||
        (item.productName && p.name && p.name.toLowerCase() === item.productName.toLowerCase())
    );

  let totalBilled = 0;
  let totalCollected = 0;
  let totalPending = 0;
  let totalTax = 0;
  let totalCOGS = 0;
  let last30dBilled = 0;
  let last7dBilled = 0;
  let todaySales = 0;

  const customerDueMap = {};

  invoices.forEach((inv) => {
    const grand = Math.max(0, Number(inv.grandTotal || 0) - Number(inv.returnedTotal || 0));
    const paid = Number(inv.amountPaid || 0);
    const bal = Number(inv.balance || 0);
    const invTime = inv.date ? new Date(inv.date).getTime() : 0;

    totalBilled += grand;
    totalCollected += paid;
    totalPending += bal;
    totalTax += Number(inv.taxTotal || 0);

    if (invTime >= thirtyDaysAgo) last30dBilled += grand;
    if (invTime >= sevenDaysAgo) last7dBilled += grand;
    if (inv.date && inv.date.startsWith(todayStr)) todaySales += grand;

    if (bal > 0) {
      const custKey = inv.customerId || inv.customerName || 'WALK_IN';
      if (!customerDueMap[custKey]) {
        customerDueMap[custKey] = {
          customerId: inv.customerId || null,
          name: inv.customerName || 'Walk-in Customer',
          phone: inv.customerPhone || '',
          pendingBalance: 0,
          unpaidInvoices: 0
        };
      }
      customerDueMap[custKey].pendingBalance += bal;
      customerDueMap[custKey].unpaidInvoices += 1;
    }

    if (Array.isArray(inv.items)) {
      inv.items.forEach((item) => {
        const prod = matchProduct(item);
        const qty = Number(item.quantity !== undefined ? item.quantity : item.qty || 1) || 1;
        const lineTotal = Number(item.total !== undefined ? item.total : qty * Number(item.unitPrice || 0));
        const cost = prod ? Number(prod.costPrice || 0) : Number(item.costPrice || 0);
        totalCOGS += cost * qty;

        const key = prod ? prod.id : `name:${(item.productName || 'unknown').toLowerCase()}`;
        if (!prodStatsAll[key]) prodStatsAll[key] = { units: 0, revenue: 0 };
        prodStatsAll[key].units += qty;
        prodStatsAll[key].revenue += lineTotal;

        if (invTime >= thirtyDaysAgo) {
          if (!prodStats30d[key]) prodStats30d[key] = { units: 0, revenue: 0 };
          prodStats30d[key].units += qty;
          prodStats30d[key].revenue += lineTotal;
        }
      });
    }
  });

  const totalExpenses = expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const grossProfit = totalBilled - totalCOGS;
  const netProfit = grossProfit - totalExpenses;
  const profitMarginPct = totalBilled > 0 ? Number(((netProfit / totalBilled) * 100).toFixed(1)) : 0;

  // Build Reorder & Margin Forecast per product
  const forecastItems = products.map((p) => {
    const qty = Number(p.quantity || 0);
    const threshold = Number(p.lowStockThreshold || 5);
    const price = Number(p.price || 0);
    const costPrice = Number(p.costPrice || 0);
    const s30 = prodStats30d[p.id] || { units: 0, revenue: 0 };
    const sAll = prodStatsAll[p.id] || { units: 0, revenue: 0 };

    const dailyVelocity = Number((s30.units / 30).toFixed(2));
    const daysLeft = qty <= 0 ? 0 : dailyVelocity > 0 ? Math.floor(qty / dailyVelocity) : null;

    let urgency = 'HEALTHY';
    if (qty <= 0 || (daysLeft !== null && daysLeft <= 3)) {
      urgency = 'CRITICAL';
    } else if (qty <= threshold || (daysLeft !== null && daysLeft <= 10)) {
      urgency = 'WARNING';
    }

    // Target 21 days of cover, or at least 2x threshold when low
    const target21d = dailyVelocity > 0 ? Math.ceil(dailyVelocity * 21) : Math.max(threshold * 2, 10);
    const suggestedReorderQty = urgency === 'HEALTHY' ? 0 : Math.max(1, target21d - Math.max(0, qty));
    const estimatedReorderCost = Number((suggestedReorderQty * costPrice).toFixed(2));

    const unitMargin = Number((price - costPrice).toFixed(2));
    const marginPct = price > 0 ? Number((((price - costPrice) / price) * 100).toFixed(1)) : 0;

    return {
      productId: p.id,
      name: p.name,
      sku: p.sku || '',
      category: p.category || 'General',
      unit: p.unit || 'pcs',
      currentStock: qty,
      lowStockThreshold: threshold,
      costPrice,
      price,
      unitMargin,
      marginPct,
      unitsSold30d: s30.units,
      revenue30d: Number(s30.revenue.toFixed(2)),
      totalUnitsSold: sAll.units,
      dailyVelocity,
      daysLeft,
      urgency,
      suggestedReorderQty,
      estimatedReorderCost
    };
  });

  const urgencyRank = { CRITICAL: 0, WARNING: 1, HEALTHY: 2 };
  forecastItems.sort((a, b) => {
    if (urgencyRank[a.urgency] !== urgencyRank[b.urgency]) {
      return urgencyRank[a.urgency] - urgencyRank[b.urgency];
    }
    const da = a.daysLeft === null ? 99999 : a.daysLeft;
    const dbDays = b.daysLeft === null ? 99999 : b.daysLeft;
    if (da !== dbDays) return da - dbDays;
    return b.unitsSold30d - a.unitsSold30d;
  });

  const criticalItems = forecastItems.filter((i) => i.urgency === 'CRITICAL');
  const warningItems = forecastItems.filter((i) => i.urgency === 'WARNING');
  const needsReorderItems = forecastItems.filter((i) => i.urgency !== 'HEALTHY');

  const topMarginProducts = forecastItems
    .filter((i) => i.price > 0)
    .slice()
    .sort((a, b) => b.marginPct - a.marginPct || b.unitMargin - a.unitMargin)
    .slice(0, 5);

  const pendingCustomers = Object.values(customerDueMap)
    .sort((a, b) => b.pendingBalance - a.pendingBalance)
    .slice(0, 8);

  const expenseCategories = {};
  expenses.forEach((e) => {
    const cat = e.category || 'General';
    expenseCategories[cat] = (expenseCategories[cat] || 0) + Number(e.amount || 0);
  });
  const topExpenseCategories = Object.entries(expenseCategories)
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const expiringProducts = products
    .filter((p) => p.expiryDate)
    .map((p) => {
      const exp = new Date(p.expiryDate);
      exp.setHours(0, 0, 0, 0);
      const daysToExpiry = Math.ceil((exp.getTime() - todayStart.getTime()) / (1000 * 60 * 60 * 24));
      return {
        name: p.name,
        batchNo: p.batchNo || '-',
        expiryDate: p.expiryDate,
        quantity: Number(p.quantity || 0),
        unit: p.unit || 'pcs',
        daysToExpiry
      };
    })
    .filter((p) => p.daysToExpiry <= 30)
    .sort((a, b) => a.daysToExpiry - b.daysToExpiry);

  return {
    currency,
    businessName: business.businessName || 'Your Business',
    totals: {
      totalBilled: Number(totalBilled.toFixed(2)),
      totalCollected: Number(totalCollected.toFixed(2)),
      totalPending: Number(totalPending.toFixed(2)),
      totalTax: Number(totalTax.toFixed(2)),
      totalCOGS: Number(totalCOGS.toFixed(2)),
      grossProfit: Number(grossProfit.toFixed(2)),
      totalExpenses: Number(totalExpenses.toFixed(2)),
      netProfit: Number(netProfit.toFixed(2)),
      profitMarginPct,
      todaySales: Number(todaySales.toFixed(2)),
      last7dBilled: Number(last7dBilled.toFixed(2)),
      last30dBilled: Number(last30dBilled.toFixed(2)),
      invoiceCount: invoices.length,
      productCount: products.length,
      customerCount: customers.length,
      supplierCount: suppliers.length
    },
    forecastSummary: {
      criticalCount: criticalItems.length,
      warningCount: warningItems.length,
      healthyCount: forecastItems.length - needsReorderItems.length,
      needsReorderCount: needsReorderItems.length,
      totalEstimatedReorderCost: Number(
        needsReorderItems.reduce((s, i) => s + i.estimatedReorderCost, 0).toFixed(2)
      )
    },
    forecastItems,
    needsReorderItems,
    topMarginProducts,
    pendingCustomers,
    topExpenseCategories,
    expiringProducts
  };
}

function fmt(val, cur) {
  return `${cur}${Number(val || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function buildDeterministicReply(question, snap) {
  const q = question.toLowerCase();
  const c = snap.currency;
  const t = snap.totals;

  // 0. Expiry / Batch intent
  if (/(expir|batch|shelf)/.test(q)) {
    if (snap.expiringProducts.length === 0) {
      return {
        answer: 'No products are expired or expiring within the next 30 days.',
        highlights: [{ label: 'Expiring (≤30d)', value: '0', tone: 'success' }],
        table: null,
        actions: [{ label: 'View Stock Catalog', path: '/products' }]
      };
    }
    return {
      answer: `${snap.expiringProducts.length} product(s) are expired or expiring within 30 days.`,
      highlights: [
        { label: 'Expired', value: String(snap.expiringProducts.filter((p) => p.daysToExpiry < 0).length), tone: 'danger' },
        { label: 'Expiring ≤30d', value: String(snap.expiringProducts.filter((p) => p.daysToExpiry >= 0).length), tone: 'warning' }
      ],
      table: {
        columns: ['Product', 'Batch', 'Stock', 'Expiry', 'Status'],
        rows: snap.expiringProducts.slice(0, 6).map((p) => [
          p.name,
          p.batchNo,
          `${p.quantity} ${p.unit}`,
          new Date(p.expiryDate).toLocaleDateString('en-IN'),
          p.daysToExpiry < 0 ? `Expired ${Math.abs(p.daysToExpiry)}d ago` : `${p.daysToExpiry}d left`
        ])
      },
      actions: [{ label: 'Check Inventory', path: '/products' }]
    };
  }

  // 1. Stockout / Reorder / Low Stock intent
  if (/(stock|restock|reorder|run out|empty|low|forecast|inventory|days left|po)/.test(q)) {
    const urgent = snap.needsReorderItems.slice(0, 6);
    const poDraftItems = urgent.map((i) => ({
      productId: i.productId,
      qty: i.suggestedReorderQty,
      unitCost: i.costPrice
    }));

    if (urgent.length === 0) {
      return {
        answer: `All ${t.productCount} products are currently healthy! No immediate restocks are predicted based on your 30-day sales velocity.`,
        highlights: [
          { label: 'Healthy SKUs', value: String(snap.forecastSummary.healthyCount), tone: 'success' },
          { label: 'Critical Items', value: '0', tone: 'success' }
        ],
        table: null,
        actions: [{ label: 'View Inventory', path: '/products' }]
      };
    }

    return {
      answer: `${snap.forecastSummary.criticalCount} critical and ${snap.forecastSummary.warningCount} warning SKU(s) need attention. Based on your 30-day sales velocity, ordering the suggested 21-day cover quantities will cost roughly ${fmt(snap.forecastSummary.totalEstimatedReorderCost, c)}.`,
      highlights: [
        { label: 'Critical SKUs', value: String(snap.forecastSummary.criticalCount), tone: 'danger' },
        { label: 'Warning SKUs', value: String(snap.forecastSummary.warningCount), tone: 'warning' },
        { label: 'Est. Reorder Cost', value: fmt(snap.forecastSummary.totalEstimatedReorderCost, c), tone: 'info' }
      ],
      table: {
        columns: ['Product', 'Stock', 'Sold (30d)', 'Days Left', 'Suggested PO Qty'],
        rows: urgent.map((i) => [
          i.name,
          `${i.currentStock} ${i.unit}`,
          String(i.unitsSold30d),
          i.daysLeft === null ? 'Slow/No sales' : i.daysLeft === 0 ? 'Out now' : `~${i.daysLeft}d`,
          `+${i.suggestedReorderQty} ${i.unit}`
        ])
      },
      actions: [
        { label: 'Draft Purchase Order', path: '/suppliers', state: { draftPOItems: poDraftItems } },
        { label: 'Open Stock Catalog', path: '/products' }
      ]
    };
  }

  // 2. Profit / Margin / Top Products intent
  if (/(margin|profit|profitable|top|best|earner|gross|net|p&l|pnl)/.test(q)) {
    return {
      answer: `Your net profit is ${fmt(t.netProfit, c)} (${t.profitMarginPct}% net margin) across ${t.invoiceCount} invoices—derived from ${fmt(t.totalBilled, c)} billed minus ${fmt(t.totalCOGS, c)} COGS and ${fmt(t.totalExpenses, c)} operating expenses.`,
      highlights: [
        { label: 'Net Profit', value: fmt(t.netProfit, c), tone: t.netProfit >= 0 ? 'success' : 'danger' },
        { label: 'Net Margin', value: `${t.profitMarginPct}%`, tone: 'info' },
        { label: 'Gross Profit', value: fmt(t.grossProfit, c), tone: 'primary' }
      ],
      table: snap.topMarginProducts.length
        ? {
            columns: ['Product', 'Cost', 'Sell Price', 'Unit Margin', 'Margin %'],
            rows: snap.topMarginProducts.map((p) => [
              p.name,
              fmt(p.costPrice, c),
              fmt(p.price, c),
              fmt(p.unitMargin, c),
              `${p.marginPct}%`
            ])
          }
        : null,
      actions: [{ label: 'Open Full P&L Report', path: '/reports' }]
    };
  }

  // 3. Pending Dues / Receivables / Customers intent
  if (/(due|owe|pending|receivable|balance|credit|customer|collect|unpaid)/.test(q)) {
    if (snap.pendingCustomers.length === 0) {
      return {
        answer: `Great news—there are zero pending receivables right now. All ${t.invoiceCount} invoices are settled.`,
        highlights: [
          { label: 'Pending Dues', value: fmt(0, c), tone: 'success' },
          { label: 'Total Collected', value: fmt(t.totalCollected, c), tone: 'primary' }
        ],
        table: null,
        actions: [{ label: 'View Customers', path: '/customers' }]
      };
    }

    return {
      answer: `You have ${fmt(t.totalPending, c)} in pending customer receivables across ${snap.pendingCustomers.length} active account(s). Top debtor: ${snap.pendingCustomers[0].name} (${fmt(snap.pendingCustomers[0].pendingBalance, c)}).`,
      highlights: [
        { label: 'Total Pending', value: fmt(t.totalPending, c), tone: 'warning' },
        { label: 'Total Collected', value: fmt(t.totalCollected, c), tone: 'success' }
      ],
      table: {
        columns: ['Customer', 'Phone', 'Unpaid Bills', 'Pending Due'],
        rows: snap.pendingCustomers.map((cu) => [
          cu.name,
          cu.phone || '-',
          String(cu.unpaidInvoices),
          fmt(cu.pendingBalance, c)
        ])
      },
      actions: [
        { label: 'Collect Due / Send Payment Links', path: '/sales?tab=history' },
        { label: 'Customer Ledger', path: '/customers' }
      ]
    };
  }

  // 4. Expenses / Spending intent
  if (/(expense|spend|spending|cost|overhead|gst|tax)/.test(q)) {
    return {
      answer: `Total recorded operating expenses are ${fmt(t.totalExpenses, c)} and total GST/tax billed is ${fmt(t.totalTax, c)}.`,
      highlights: [
        { label: 'Operating Expenses', value: fmt(t.totalExpenses, c), tone: 'warning' },
        { label: 'GST Collected', value: fmt(t.totalTax, c), tone: 'info' },
        { label: 'Net Profit', value: fmt(t.netProfit, c), tone: t.netProfit >= 0 ? 'success' : 'danger' }
      ],
      table: snap.topExpenseCategories.length
        ? {
            columns: ['Expense Category', 'Total Spend'],
            rows: snap.topExpenseCategories.map((e) => [e.category, fmt(e.amount, c)])
          }
        : null,
      actions: [
        { label: 'Manage Expenses', path: '/expenses' },
        { label: 'GST Reports', path: '/reports' }
      ]
    };
  }

  // 5. Explicit Sales & Business Summary intent
  if (/(summary|overview|sales|revenue|business|report|today|month|week|total|invoice|bill|dashboard|status|how is|how are)/.test(q)) {
    return {
      answer: `${snap.businessName} has billed ${fmt(t.totalBilled, c)} across ${t.invoiceCount} invoice(s) (${fmt(t.last30dBilled, c)} in the last 30 days), collected ${fmt(t.totalCollected, c)}, with ${fmt(t.totalPending, c)} pending. ${snap.forecastSummary.needsReorderCount} SKU(s) are flagged for restocking.`,
      highlights: [
        { label: 'Last 30d Sales', value: fmt(t.last30dBilled, c), tone: 'primary' },
        { label: 'Net Profit', value: fmt(t.netProfit, c), tone: t.netProfit >= 0 ? 'success' : 'danger' },
        { label: 'Pending Dues', value: fmt(t.totalPending, c), tone: 'warning' },
        { label: 'Restock Alerts', value: String(snap.forecastSummary.needsReorderCount), tone: snap.forecastSummary.criticalCount > 0 ? 'danger' : 'info' }
      ],
      table: null,
      actions: [
        { label: 'View P&L Reports', path: '/reports' },
        { label: 'Suppliers & PO', path: '/suppliers' }
      ]
    };
  }

  // 6. Honest fallback for off-DB / unsupported questions (when no LLM key is configured)
  return {
    answer:
      "I couldn't find data for that question in your BizManager records. In local mode, I can only answer questions about your store's sales & revenue, stock & reorder forecasts, profit margins, expenses & GST, and customer dues.",
    highlights: [],
    table: null,
    actions: []
  };
}

async function tryLLMEnhancement(question, snap, baseReply) {
  const geminiKey = process.env.GEMINI_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  if (!geminiKey && !openaiKey) return { text: null, provider: null };

  const compactContext = JSON.stringify({
    businessName: snap.businessName,
    currency: snap.currency,
    totals: snap.totals,
    forecastSummary: snap.forecastSummary,
    topNeedsReorder: snap.needsReorderItems.slice(0, 5),
    topMarginProducts: snap.topMarginProducts,
    pendingCustomers: snap.pendingCustomers.slice(0, 5),
    topExpenseCategories: snap.topExpenseCategories
  });

  const prompt = `You are BizManager AI Copilot for ${snap.businessName}. Answer the owner's question concisely in 2-3 sentences using ONLY the exact numbers in this verified JSON snapshot. Never invent figures.\n\nSnapshot: ${compactContext}\n\nQuestion: ${question}`;

  try {
    if (geminiKey) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
        }
      );
      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) return { text, provider: 'Gemini AI + Live Ledger' };
      }
    } else if (openaiKey) {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 220
        })
      });
      if (res.ok) {
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content?.trim();
        if (text) return { text, provider: 'OpenAI + Live Ledger' };
      }
    }
  } catch {
    // Graceful fallback to deterministic engine
  }

  return { text: baseReply.answer, provider: null };
}

// GET /api/copilot/forecast - sales-velocity & reorder forecast
router.get('/forecast', (req, res) => {
  const snap = computeBusinessSnapshot(req.user.businessId);
  res.json({
    currency: snap.currency,
    summary: snap.forecastSummary,
    items: snap.forecastItems,
    generatedAt: new Date().toISOString()
  });
});

// POST /api/copilot/ask - natural-language business Q&A (rate-limited #20)
router.post('/ask', copilotRateLimiter, async (req, res) => {
  const { question } = req.body || {};
  if (!question || !String(question).trim()) {
    return res.status(400).json({ message: 'Please enter a question for the Business Copilot.' });
  }

  const cleanQ = String(question).trim();
  const snap = computeBusinessSnapshot(req.user.businessId);
  const baseReply = buildDeterministicReply(cleanQ, snap);
  const llm = await tryLLMEnhancement(cleanQ, snap, baseReply);

  res.json({
    question: cleanQ,
    answer: llm.text || baseReply.answer,
    highlights: baseReply.highlights,
    table: baseReply.table,
    actions: baseReply.actions,
    poweredBy: llm.provider || 'BizManager Analytics Engine',
    generatedAt: new Date().toISOString()
  });
});

module.exports = router;
