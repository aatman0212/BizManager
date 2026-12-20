#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: bash deploy/setup-azure-ubuntu.sh <domain-or-sslip-host>"
  echo "Example: bash deploy/setup-azure-ubuntu.sh biz.yourdomain.me"
  echo "Example (no domain): bash deploy/setup-azure-ubuntu.sh 20.10.30.40.sslip.io"
  exit 1
fi

APP_HOST="$1"
APP_URL="https://${APP_HOST}"
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="/var/lib/bizmanager"

echo "==> Installing Node.js 20, PM2, and Caddy..."
sudo apt-get update -y
sudo apt-get install -y curl git debian-keyring debian-archive-keyring apt-transport-https

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y caddy
fi

sudo npm install -g pm2

echo "==> Preparing persistent data directory at ${DATA_DIR}..."
sudo mkdir -p "${DATA_DIR}"
sudo chown -R "$USER:$USER" "${DATA_DIR}"

echo "==> Updating canonical & SEO URLs for ${APP_URL}..."
cd "${APP_DIR}"
node scripts/set-domain.js "${APP_URL}"

echo "==> Installing dependencies and building frontend..."
npm --prefix backend install --omit=dev
npm --prefix frontend install
npm --prefix frontend run build

if [ ! -f "${APP_DIR}/backend/.env" ]; then
  echo "==> Creating backend/.env with cryptographically random secrets..."
  JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  WEBHOOK_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  cat > "${APP_DIR}/backend/.env" <<EOF
NODE_ENV=production
PORT=5000
PUBLIC_APP_URL=${APP_URL}
ALLOWED_ORIGINS=${APP_URL}
DISABLE_MYSQL=true
BIZMANAGER_DB_PATH=${DATA_DIR}/db.json
JWT_SECRET=${JWT_SECRET}
PAYMENT_WEBHOOK_SECRET=${WEBHOOK_SECRET}
# Set true for portfolio demo self-checkout; keep false in real stores
ENABLE_DEMO_CHECKOUT=false
# Optional Razorpay API credentials (Test mode rzp_test_... is free)
# RAZORPAY_KEY_ID=
# RAZORPAY_KEY_SECRET=
EOF
  chmod 600 "${APP_DIR}/backend/.env"
else
  echo "==> Keeping existing backend/.env untouched."
fi

echo "==> Starting BizManager continuously with PM2..."
pm2 delete bizmanager >/dev/null 2>&1 || true
pm2 start backend/server.js --name bizmanager
pm2 save

echo "==> Configuring Caddy reverse proxy for automatic HTTPS (${APP_HOST})..."
sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
${APP_HOST} {
    reverse_proxy 127.0.0.1:5000
}
EOF
sudo systemctl enable caddy
sudo systemctl restart caddy

echo ""
echo "======================================================"
echo "Deployment complete!"
echo "App URL: ${APP_URL}"
echo "Database path: ${DATA_DIR}/db.json"
echo ""
echo "IMPORTANT: Run the startup command printed below if you want PM2 to auto-start on VM reboot:"
pm2 startup || true
echo "======================================================"
