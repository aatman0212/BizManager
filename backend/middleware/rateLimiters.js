const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

function buildLimiter({ windowMs, max, message, keyBuilder }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { message },
    keyGenerator: keyBuilder
  });
}

// #18: Login / Signup brute-force protection (per IP + target email)
const authRateLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_RATE_LIMIT_MAX) || 15,
  message: 'Too many authentication attempts. Please try again in 15 minutes.',
  keyBuilder: (req) => {
    const ip = ipKeyGenerator(req.ip || '0.0.0.0');
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : 'none';
    return `${ip}:${email}`;
  }
});

// #19: Password reset request / submit protection
const resetRateLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.RESET_RATE_LIMIT_MAX) || 5,
  message: 'Too many password reset attempts. Please wait 15 minutes before retrying.',
  keyBuilder: (req) => {
    const ip = ipKeyGenerator(req.ip || '0.0.0.0');
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : 'token';
    return `reset:${ip}:${email}`;
  }
});

// #20: AI Copilot per-user/business spend & request limiter
const copilotRateLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.COPILOT_RATE_LIMIT_MAX) || 30,
  message: 'Copilot rate limit reached. Please wait a few minutes before sending more queries.',
  keyBuilder: (req) => {
    if (req.user?.userId) return `copilot:user:${req.user.userId}`;
    if (req.user?.businessId) return `copilot:biz:${req.user.businessId}`;
    return `copilot:ip:${ipKeyGenerator(req.ip || '0.0.0.0')}`;
  }
});

module.exports = {
  authRateLimiter,
  resetRateLimiter,
  copilotRateLimiter
};
