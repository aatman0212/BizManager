const fs = require('fs');
const path = require('path');

const rawUrl = process.argv[2];
if (!rawUrl || !/^https?:\/\/[^\s/]+/i.test(rawUrl)) {
  console.error('Usage: node scripts/set-domain.js https://your-domain.me');
  process.exit(1);
}

const baseUrl = rawUrl.replace(/\/+$/, '');
const targets = [
  path.join(__dirname, '../frontend/index.html'),
  path.join(__dirname, '../frontend/public/robots.txt'),
  path.join(__dirname, '../frontend/public/sitemap.xml')
];

for (const filePath of targets) {
  const original = fs.readFileSync(filePath, 'utf8');
  const updated = original.replace(/https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/gi, baseUrl);
  fs.writeFileSync(filePath, updated, 'utf8');
  console.log(`Updated ${path.relative(process.cwd(), filePath)} -> ${baseUrl}`);
}
