const KNOWN_PLACEHOLDERS = new Set([
  'change_this_to_a_long_random_secret',
  'dev_secret',
  'dev_webhook_secret',
  'secret',
  'your-jwt-secret'
]);

function validateSecret(value, name) {
  if (!value || typeof value !== 'string') {
    throw new Error(`[SECURITY] ${name} is required in environment variables.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < 32 || KNOWN_PLACEHOLDERS.has(trimmed)) {
    throw new Error(`[SECURITY] ${name} must be a strong random string of at least 32 characters (never a placeholder).`);
  }
  return trimmed;
}

function getJwtSecret() {
  return validateSecret(process.env.JWT_SECRET, 'JWT_SECRET');
}

function getWebhookSecret() {
  const candidate =
    process.env.RAZORPAY_WEBHOOK_SECRET ||
    process.env.PAYMENT_WEBHOOK_SECRET ||
    process.env.JWT_SECRET;
  return validateSecret(candidate, 'PAYMENT_WEBHOOK_SECRET / JWT_SECRET');
}

module.exports = { getJwtSecret, getWebhookSecret, validateSecret };
