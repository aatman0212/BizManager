const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { getJwtSecret } = require('../config/secrets');
const { syncBusiness } = require('../mysql_sync');
const { authRateLimiter, resetRateLimiter } = require('../middleware/rateLimiters');
require('dotenv').config();

const router = express.Router();

const RESET_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes

function makeToken(user, business) {
  return jwt.sign(
    {
      userId: user.id,
      businessId: business.id,
      businessName: business.businessName,
      userName: user.name,
      email: user.email,
      role: user.role
    },
    getJwtSecret(),
    { expiresIn: '12h' }
  );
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

function hashResetToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken).trim()).digest('hex');
}

// POST /api/auth/signup - register a new business + initial OWNER user
router.post('/signup', authRateLimiter, (req, res) => {
  const { businessName, ownerName, email, password, mobile } = req.body;

  if (!businessName || !email || !password || !mobile) {
    return res.status(400).json({ message: 'Business name, email, password, and mobile are required.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existingBusiness = db.get('businesses').find({ email: normalizedEmail }).value();
  const existingUser = db.get('users').find({ email: normalizedEmail }).value();
  if (existingBusiness || existingUser) {
    return res.status(409).json({ message: 'An account with this email already exists.' });
  }

  if (password.length < 6) {
    return res.status(400).json({ message: 'Password must be at least 6 characters.' });
  }

  const now = new Date().toISOString();
  const hashedPassword = bcrypt.hashSync(password, 10);
  const newBusiness = {
    id: uuidv4(),
    businessName: businessName.trim(),
    ownerName: (ownerName || businessName).trim(),
    email: normalizedEmail,
    password: hashedPassword,
    mobile: mobile.trim(),
    createdAt: now
  };

  const ownerUser = {
    id: uuidv4(),
    businessId: newBusiness.id,
    name: newBusiness.ownerName,
    email: normalizedEmail,
    password: hashedPassword,
    role: 'OWNER',
    active: true,
    createdAt: now
  };

  db.get('businesses').push(newBusiness).write();
  db.get('users').push(ownerUser).write();

  const token = makeToken(ownerUser, newBusiness);
  res.status(201).json({
    token,
    businessName: newBusiness.businessName,
    email: ownerUser.email,
    userId: ownerUser.id,
    userName: ownerUser.name,
    role: ownerUser.role
  });
});

// POST /api/auth/login - supports owner & staff users (+ seamless migration for legacy business accounts)
router.post('/login', authRateLimiter, (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ message: 'Email and password are required.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  let user = db.get('users').find({ email: normalizedEmail }).value();

  // Auto-provision OWNER user for legacy businesses created before multi-user support
  if (!user) {
    const legacyBiz = db.get('businesses').find({ email: normalizedEmail }).value();
    if (!legacyBiz) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }
    const isMatch = bcrypt.compareSync(password, legacyBiz.password);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }
    user = {
      id: uuidv4(),
      businessId: legacyBiz.id,
      name: legacyBiz.ownerName || legacyBiz.businessName,
      email: legacyBiz.email,
      password: legacyBiz.password,
      role: 'OWNER',
      active: true,
      createdAt: legacyBiz.createdAt || new Date().toISOString()
    };
    db.get('users').push(user).write();
  } else {
    if (user.active === false) {
      return res.status(403).json({ message: 'Your staff account has been deactivated. Contact your business owner.' });
    }
    const isMatch = bcrypt.compareSync(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }
  }

  const business = db.get('businesses').find({ id: user.businessId }).value();
  if (!business) {
    return res.status(404).json({ message: 'Associated business workspace not found.' });
  }

  const token = makeToken(user, business);
  res.json({
    token,
    businessName: business.businessName,
    email: user.email,
    userId: user.id,
    userName: user.name,
    role: user.role
  });
});

// POST /api/auth/forgot-password - issue single-use, hashed, 30-min reset token (#8 & #19)
router.post('/forgot-password', resetRateLimiter, (req, res) => {
  const { email } = req.body || {};
  if (!email || typeof email !== 'string' || !email.trim()) {
    return res.status(400).json({ message: 'Please enter a valid email address.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const genericResponse = {
    message: 'If an account exists for this email, password reset instructions have been sent.'
  };

  let user = db.get('users').find({ email: normalizedEmail }).value();
  if (!user) {
    const legacyBiz = db.get('businesses').find({ email: normalizedEmail }).value();
    if (legacyBiz) {
      user = {
        id: uuidv4(),
        businessId: legacyBiz.id,
        name: legacyBiz.ownerName || legacyBiz.businessName,
        email: legacyBiz.email,
        password: legacyBiz.password,
        role: 'OWNER',
        active: true,
        createdAt: legacyBiz.createdAt || new Date().toISOString()
      };
      db.get('users').push(user).write();
    }
  }

  if (!user || user.active === false) {
    return res.json(genericResponse);
  }

  const now = new Date();
  // Invalidate any prior unused tokens for this user
  (db.get('passwordResets').filter({ userId: user.id, used: false }).value() || []).forEach((oldTok) => {
    db.get('passwordResets').find({ id: oldTok.id }).assign({ used: true, usedAt: now.toISOString() }).write();
  });

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashResetToken(rawToken);
  const resetRecord = {
    id: uuidv4(),
    userId: user.id,
    businessId: user.businessId,
    tokenHash,
    expiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MS).toISOString(),
    used: false,
    usedAt: null,
    createdAt: now.toISOString()
  };

  db.get('passwordResets').push(resetRecord).write();

  const resetUrl = `${getBaseOrigin(req)}/reset-password?token=${rawToken}`;
  console.log(`[PASSWORD RESET] Reset link generated for ${user.email}: ${resetUrl}`);

  // In non-production without SMTP configured, expose devResetUrl so local testing works seamlessly
  if (process.env.NODE_ENV !== 'production' && !process.env.SMTP_HOST) {
    return res.json({ ...genericResponse, devResetUrl: resetUrl });
  }

  return res.json(genericResponse);
});

// POST /api/auth/reset-password - verify single-use token and update password
router.post('/reset-password', resetRateLimiter, (req, res) => {
  const { token, newPassword } = req.body || {};

  if (!token || typeof token !== 'string' || !token.trim()) {
    return res.status(400).json({ message: 'Reset token is required.' });
  }
  if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 6) {
    return res.status(400).json({ message: 'New password must be at least 6 characters.' });
  }

  const tokenHash = hashResetToken(token);
  const record = db.get('passwordResets').find({ tokenHash }).value();

  if (!record || record.used || new Date(record.expiresAt).getTime() <= Date.now()) {
    return res.status(400).json({ message: 'Invalid, expired, or already used password reset token.' });
  }

  const user = db.get('users').find({ id: record.userId, businessId: record.businessId }).value();
  if (!user) {
    return res.status(404).json({ message: 'User account not found.' });
  }
  if (user.active === false) {
    return res.status(403).json({ message: 'This staff account has been deactivated.' });
  }

  const nowIso = new Date().toISOString();
  const hashedPassword = bcrypt.hashSync(newPassword, 10);

  db.get('users').find({ id: user.id }).assign({ password: hashedPassword }).write();

  // Keep business owner password synchronized if this user is the primary business owner email
  const biz = db.get('businesses').find({ id: user.businessId }).value();
  if (biz && biz.email === user.email) {
    db.get('businesses').find({ id: biz.id }).assign({ password: hashedPassword }).write();
    syncBusiness(db.get('businesses').find({ id: biz.id }).value());
  }

  // Mark token single-use consumed
  db.get('passwordResets').find({ id: record.id }).assign({ used: true, usedAt: nowIso }).write();

  res.json({ message: 'Password reset successful. You can now sign in with your new password.' });
});

module.exports = router;
