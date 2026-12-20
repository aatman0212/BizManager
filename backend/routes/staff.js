const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { requireRole } = require('../middleware/auth');

const router = express.Router();

const ASSIGNABLE_ROLES = ['OWNER', 'MANAGER', 'CASHIER'];

function sanitizeUser(user) {
  const { password, ...safe } = user;
  return safe;
}

// GET /api/staff - list staff accounts for this business (OWNER or MANAGER)
router.get('/', requireRole('OWNER', 'MANAGER'), (req, res) => {
  const businessId = req.user.businessId;
  const users = db.get('users').filter({ businessId }).value() || [];
  const sorted = users
    .slice()
    .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0))
    .map(sanitizeUser);
  res.json(sorted);
});

// POST /api/staff - create a new staff account (OWNER only)
router.post('/', requireRole('OWNER'), (req, res) => {
  const businessId = req.user.businessId;
  const { name, email, password, role } = req.body;

  if (!name || !email || !password) {
    return res.status(400).json({ message: 'Name, email, and password are required.' });
  }

  if (password.length < 6) {
    return res.status(400).json({ message: 'Password must be at least 6 characters.' });
  }

  const normalizedRole = (role || 'CASHIER').toUpperCase();
  if (!ASSIGNABLE_ROLES.includes(normalizedRole)) {
    return res.status(400).json({ message: 'Invalid role. Choose OWNER, MANAGER, or CASHIER.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existingUser = db.get('users').find({ email: normalizedEmail }).value();
  const existingBiz = db.get('businesses').find({ email: normalizedEmail }).value();
  if (existingUser || existingBiz) {
    return res.status(409).json({ message: 'An account with this email already exists.' });
  }

  const newUser = {
    id: uuidv4(),
    businessId,
    name: name.trim(),
    email: normalizedEmail,
    password: bcrypt.hashSync(password, 10),
    role: normalizedRole,
    active: true,
    createdAt: new Date().toISOString()
  };

  db.get('users').push(newUser).write();
  res.status(201).json(sanitizeUser(newUser));
});

// PATCH /api/staff/:id - update role or active status (OWNER only)
router.patch('/:id', requireRole('OWNER'), (req, res) => {
  const businessId = req.user.businessId;
  const target = db.get('users').find({ id: req.params.id, businessId }).value();
  if (!target) {
    return res.status(404).json({ message: 'Staff member not found.' });
  }

  const { name, role, active, password } = req.body;
  const updates = {};

  if (name !== undefined && name.trim()) {
    updates.name = name.trim();
  }

  if (role !== undefined) {
    const normalizedRole = String(role).toUpperCase();
    if (!ASSIGNABLE_ROLES.includes(normalizedRole)) {
      return res.status(400).json({ message: 'Invalid role. Choose OWNER, MANAGER, or CASHIER.' });
    }
    if (target.id === req.user.userId && normalizedRole !== 'OWNER') {
      return res.status(400).json({ message: 'You cannot demote your own OWNER account.' });
    }
    updates.role = normalizedRole;
  }

  if (active !== undefined) {
    if (target.id === req.user.userId && active === false) {
      return res.status(400).json({ message: 'You cannot deactivate your own active session.' });
    }
    updates.active = Boolean(active);
  }

  if (password !== undefined && password !== '') {
    if (password.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }
    updates.password = bcrypt.hashSync(password, 10);
  }

  db.get('users').find({ id: req.params.id, businessId }).assign(updates).write();
  const updated = db.get('users').find({ id: req.params.id, businessId }).value();
  res.json(sanitizeUser(updated));
});

// DELETE /api/staff/:id - remove a staff account (OWNER only)
router.delete('/:id', requireRole('OWNER'), (req, res) => {
  const businessId = req.user.businessId;
  const target = db.get('users').find({ id: req.params.id, businessId }).value();
  if (!target) {
    return res.status(404).json({ message: 'Staff member not found.' });
  }

  if (target.id === req.user.userId) {
    return res.status(400).json({ message: 'You cannot delete your own active account.' });
  }

  db.get('users').remove({ id: req.params.id, businessId }).write();
  res.json({ message: 'Staff member removed.' });
});

module.exports = router;
