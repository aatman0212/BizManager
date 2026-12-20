const jwt = require('jsonwebtoken');
const db = require('../db');
const { getJwtSecret } = require('../config/secrets');
require('dotenv').config();

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'No token provided. Please log in.' });
  }

  const token = authHeader.split(' ')[1];

  try {
    const decoded = jwt.verify(token, getJwtSecret());

    // Enforce live account status & role from store when userId is present
    if (decoded.userId) {
      const user = db.get('users').find({ id: decoded.userId, businessId: decoded.businessId }).value();
      if (!user) {
        return res.status(401).json({ message: 'Account no longer exists. Please log in again.' });
      }
      if (user.active === false) {
        return res.status(403).json({ message: 'Your staff account has been deactivated.' });
      }
      decoded.role = user.role;
      decoded.userName = user.name;
    } else {
      // Legacy tokens issued before RBAC belong to the business owner
      decoded.role = decoded.role || 'OWNER';
    }

    req.user = decoded;
    req.businessId = decoded.businessId;
    next();
  } catch (err) {
    return res.status(401).json({ message: 'Invalid or expired token. Please log in again.' });
  }
}

function requireRole(...allowedRoles) {
  const normalized = allowedRoles.map((r) => String(r).toUpperCase());
  return (req, res, next) => {
    const role = (req.user?.role || '').toUpperCase();
    if (!normalized.includes(role)) {
      return res.status(403).json({
        message: `Access denied. Required role: ${normalized.join(' or ')}.`
      });
    }
    next();
  };
}

authMiddleware.requireRole = requireRole;

module.exports = authMiddleware;
