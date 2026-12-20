# BizManager — Multi-Tenant Business Management & POS SaaS

A full-stack, multi-tenant retail & wholesale management platform built with **React 18**, **Node.js/Express**, **JWT + RBAC**, **HMAC-SHA256 Verified Payment Webhooks**, **Sales-Velocity Forecasting**, and **Vector PDF Invoicing**.

---

## Architecture Overview

```
React 18 + Vite (SPA)
   ├── Public Customer Checkout (/pay/:linkToken)
   ├── Role-Guarded Workspace (OWNER / MANAGER / CASHIER)
   └── POS Barcode Scanner, Copilot Q&A, Reorder Forecaster & jsPDF Bills
          │
          ▼  REST API (/api/*) + JWT Auth
Express.js Backend (backend/server.js)
   ├── RBAC & Live Account Status Middleware (middleware/auth.js)
   ├── Payment Links & HMAC-SHA256 Webhook Engine (routes/payments.js)
   ├── Sales, Partial Billing, & Credit Note Returns (routes/sales.js)
   ├── AI Copilot & 30-Day Reorder Forecaster (routes/copilot.js)
   └── Multi-Tenant Data Layer (db.js + optional MySQL live sync)
```

---

## Key Features

### 1. Multi-User Staff Accounts & RBAC (`OWNER` / `MANAGER` / `CASHIER`)
- **Role Permissions:**
  - `OWNER`: Full admin access, business settings, store reset, staff management, and all operations.
  - `MANAGER`: Inventory, suppliers/POs, expenses, P&L/GST reports, sales returns, and copilot analytics (read-only on Business Profile).
  - `CASHIER`: POS billing, selling history, customer CRM & SMS, and view-only stock catalog (`costPrice` hidden; delete/admin routes return `403`).
- **Live Revocation & Audit Trail:** Deactivating a staff member immediately blocks existing JWT tokens; invoices and stock logs record `createdBy` (`userId`, `name`, `role`).

### 2. Multi-Item POS, Partial Billing & Sales Returns (Credit Notes)
- **Flexible POS Checkout:** Supports full, partial, split (`Cash`, `UPI`, `Card`, `Bank Transfer`, `Cheque`), and `Credit/Due` billing with GST (`inclusive` / `exclusive`), discounts, and stock validation.
- **Barcode & QR Scanning:** Camera/image barcode & QR scanning (`html5-qrcode`) plus USB scanner `Enter`-key SKU quick-add and downloadable SKU QR stickers.
- **Sales Returns & Credit Notes:** Process partial or full item returns (`POST /api/sales/invoice/:id/return`) with over-return guards, automatic `RETURN` stock restoration, balance adjustment/refund logging, and net P&L updates.

### 3. Live Payment Links, Verified Webhooks & Due Gateway
- **Shareable Checkout Portal (`/pay/:linkToken`):** Generate payment links for any `UNPAID` or `PARTIAL` invoice (with optional Razorpay Payment Links support via `.env`).
- **Cryptographic Webhook Verification:** `POST /api/payments/webhook` validates raw-body **HMAC-SHA256** signatures (`crypto.timingSafeEqual`) and enforces **idempotency** by `eventId` to prevent duplicate settlement.
- **Complete Collect Due Gateway:** Displays dynamic UPI & Checkout QR codes, shares links via WhatsApp/SMS, and polls `/api/payments/link/:linkToken/status` every 3 seconds for automatic confirmation.

### 4. AI Business Copilot & Smart Reorder Forecaster
- **30-Day Sales Velocity Forecast (`GET /api/copilot/forecast`):** Calculates daily sales velocity, **Days of Stock Left**, unit/percentage profit margins, and suggested 21-day reorder quantities with **1-Click Draft PO** creation.
- **Business Copilot (`POST /api/copilot/ask`):** Answers questions over live sales, margins, customer dues, expenses, and batch expiry—100% locally via deterministic aggregation (with optional `GEMINI_API_KEY` or `OPENAI_API_KEY` enhancement).

### 5. Inventory, Batch Expiry Alerts, Suppliers & Financials
- **Batch & Expiry Alerts:** Tracks `batchNo` and `expiryDate`, surfacing expired and ≤30-day expiring items on Dashboard and Inventory filters.
- **Vector PDF & Thermal Receipts:** Client-side PDF invoices (`jspdf`, `jspdf-autotable`) and 58mm/80mm thermal receipts.
- **P&L, GST & Backups:** Real-time Profit & Loss (net of returns), GST tax-slab breakdowns, CSV import/export, and JSON backup/restore.

---

## Setup & Run Locally

### Option A: Node.js (Zero External DB Setup)
```bash
# 1. Install backend & frontend dependencies
cd backend && npm install
cd ../frontend && npm install && npm run build

# 2. Start full-stack server (serves API + built UI on http://localhost:5000)
cd ..
npm start
```

### Option B: Docker
```bash
docker compose up --build
```

---

## Automated Tests & CI

Run the full isolated integration test suite (`node --test`, uses a temporary DB file so your store data stays untouched):

```bash
npm test
```

Tests verify multi-tenant isolation, RBAC enforcement & live deactivation, batch/expiry alerts, oversell blocking, sales returns & P&L math, HMAC-SHA256 webhook signature verification, idempotent webhook replay, and Copilot forecasting/Q&A. GitHub Actions CI runs `npm test` and `vite build` on every push via `.github/workflows/ci.yml`.
