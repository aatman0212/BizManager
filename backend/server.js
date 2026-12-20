const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const db = require('./db');
const { getJwtSecret, getWebhookSecret } = require('./config/secrets');

// Fail closed at startup if JWT or webhook secrets are missing/weak
getJwtSecret();
getWebhookSecret();

const authMiddleware = require('./middleware/auth');
const { requireRole } = authMiddleware;
const authRoutes = require('./routes/auth');
const customerRoutes = require('./routes/customers');
const productRoutes = require('./routes/products');
const salesRoutes = require('./routes/sales');
const smsRoutes = require('./routes/sms');
const businessRoutes = require('./routes/business');
const expenseRoutes = require('./routes/expenses');
const supplierRoutes = require('./routes/suppliers');
const reportRoutes = require('./routes/reports');
const staffRoutes = require('./routes/staff');
const paymentRoutes = require('./routes/payments');
const copilotRoutes = require('./routes/copilot');
const { initMySQL } = require('./mysql_sync');

const app = express();
const PORT = process.env.PORT || 5000;

app.set('trust proxy', 1);
app.disable('x-powered-by');

// Security headers (#5 Launch Audit)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://*.razorpay.com; frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com; connect-src 'self' http://localhost:5000 http://localhost:5173 http://127.0.0.1:5000 http://127.0.0.1:5173 https://api.razorpay.com https://lumberjack.razorpay.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self';"
  );
  if (req.secure || req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Initialize Live MySQL Sync (skipped during isolated unit/integration tests)
if (process.env.DISABLE_MYSQL !== 'true' && process.env.NODE_ENV !== 'test') {
  initMySQL();
}

const allowedOrigins = Array.from(
  new Set(
    [
      ...(
        process.env.ALLOWED_ORIGINS ||
        'http://localhost:5000,http://localhost:5173,http://127.0.0.1:5000,http://127.0.0.1:5173'
      )
        .split(',')
        .map((o) => o.trim()),
      ...(process.env.PUBLIC_APP_URL ? [process.env.PUBLIC_APP_URL.trim().replace(/\/$/, '')] : []),
      ...(process.env.RENDER_EXTERNAL_URL ? [process.env.RENDER_EXTERNAL_URL.trim().replace(/\/$/, '')] : [])
    ].filter(Boolean)
  )
);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    }
  })
);
// Allow larger (5mb) JSON payloads strictly on backup restore & CSV import
app.use('/api/reports/restore', express.json({ limit: '5mb' }));
app.use('/api/reports/import', express.json({ limit: '5mb' }));
// Default strict 1mb JSON limit across all other endpoints
app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    }
  })
);

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/customers', authMiddleware, customerRoutes);
app.use('/api/products', authMiddleware, productRoutes);
app.use('/api/sales', authMiddleware, salesRoutes);
app.use('/api/sms', authMiddleware, smsRoutes);
app.use('/api/business', authMiddleware, businessRoutes);
app.use('/api/staff', authMiddleware, staffRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/expenses', authMiddleware, requireRole('OWNER', 'MANAGER'), expenseRoutes);
app.use('/api/suppliers', authMiddleware, requireRole('OWNER', 'MANAGER'), supplierRoutes);
app.use('/api/reports', authMiddleware, requireRole('OWNER', 'MANAGER'), reportRoutes);
app.use('/api/copilot', authMiddleware, requireRole('OWNER', 'MANAGER'), copilotRoutes);

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'BizManager API is running.',
    storage: db.isCloudEnabled?.() ? 'cloud-mysql' : 'local-json'
  });
});

// Serve frontend static build in single-folder fullstack deployment
const frontendDist = path.join(__dirname, '../frontend/dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api/')) {
      res.sendFile(path.join(frontendDist, 'index.html'));
    }
  });
}

// Global error handler — never leak stack traces or internal details to clients (#25)
app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Request payload exceeds maximum allowed size.' });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ message: 'Invalid JSON request body.' });
  }
  console.error('[UNHANDLED SERVER ERROR]', err);
  return res.status(500).json({ message: 'An unexpected internal error occurred.' });
});

async function startServer() {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await db.initCloudStore();
      break;
    } catch (err) {
      console.error(`[CLOUD DB] Startup attempt ${attempt} failed:`, err.message);
      if (attempt === 1) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }

  const server = app.listen(PORT, () => {
    console.log(`\n======================================================`);
    console.log(`🚀 BizManager Full-Stack Application is Live!`);
    console.log(`👉 Access URL: http://localhost:${PORT}`);
    console.log(`======================================================\n`);
  });

  const gracefulShutdown = async (signal) => {
    console.log(`[SERVER] Received ${signal}, flushing store before exit...`);
    try {
      await db.flushCloudStore();
    } finally {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    }
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

if (require.main === module) {
  startServer();
}

module.exports = app;
