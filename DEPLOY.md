# Hosting BizManager 24/7 for Free (Azure for Students)

BizManager serves both `/api/*` routes and the built React app (`frontend/dist`) from `backend/server.js`, with data stored persistently in `db.json` (configurable via `BIZMANAGER_DB_PATH`).

## 1. Push Code to GitHub
Root `.gitignore` already excludes `node_modules/`, `frontend/dist/`, `backend/.env`, and `backend/db.json` so secrets and store records are never committed.

```bash
git init
git add .
git commit -m "Initial production-ready BizManager commit"
# Create a GitHub repo and push:
git remote add origin https://github.com/<your-username>/<your-repo>.git
git branch -M main
git push -u origin main
```

## 2. Activate Azure for Students (\$0, No Credit Card)
1. Apply for the **GitHub Student Developer Pack**: https://education.github.com/pack
2. Activate **Azure for Students** (\$100 credit/year, no card required): https://azure.microsoft.com/free/students
3. In the Azure Portal, create a **Virtual Machine**:
   - **Image:** Ubuntu Server 24.04 LTS (or 22.04 LTS)
   - **Size:** `Standard_B1s`
   - **Inbound Ports:** Allow **SSH (22)**, **HTTP (80)**, and **HTTPS (443)**

## 3. One-Command Server Setup on the Azure VM
SSH into your Ubuntu VM (`ssh azureuser@<VM_PUBLIC_IP>`), clone your repo, and run the automated setup script:

```bash
git clone https://github.com/<your-username>/<your-repo>.git bizmanager
cd bizmanager
bash deploy/setup-azure-ubuntu.sh <VM_PUBLIC_IP>.sslip.io
```

*(If you claimed a free `.me` / `.tech` student domain and pointed its DNS `A` record to `<VM_PUBLIC_IP>`, pass `yourdomain.me` instead of `<VM_PUBLIC_IP>.sslip.io`.)*

The script automatically:
- Installs Node.js 20, PM2, and Caddy (for free automatic Let's Encrypt HTTPS).
- Generates secure 64-char `JWT_SECRET` and `PAYMENT_WEBHOOK_SECRET` in `backend/.env`.
- Stores persistent data at `/var/lib/bizmanager/db.json` so `git pull` updates never overwrite your store database.
- Builds `frontend/dist` with your HTTPS domain in SEO tags (`index.html`, `robots.txt`, `sitemap.xml`).
- Keeps `backend/server.js` running continuously 24/7 via PM2.

## Updating Later
```bash
cd ~/bizmanager
git pull
npm --prefix backend install --omit=dev
npm --prefix frontend install && npm --prefix frontend run build
pm2 restart bizmanager
```
