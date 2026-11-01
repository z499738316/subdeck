import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv[2] || path.join(here, '..', 'dist'));
const extensionDir = here;
const indexPath = path.join(dist, 'index.html');

if (!fs.existsSync(indexPath)) {
  console.error(`[configdeck] dist/index.html not found: ${indexPath}`);
  process.exit(1);
}

for (const name of ['configdeck-extension.js', 'configdeck-extension.css']) {
  fs.copyFileSync(path.join(extensionDir, name), path.join(dist, name));
}

let html = fs.readFileSync(indexPath, 'utf8');
if (!html.includes('/configdeck-extension.css')) {
  html = html.replace(
    /<\/head>/i,
    '  <link rel="stylesheet" href="/configdeck-extension.css">\n</head>'
  );
}
if (!html.includes('/configdeck-extension.js')) {
  html = html.replace(
    /<\/body>/i,
    '  <script defer src="/configdeck-extension.js"></script>\n</body>'
  );
}
fs.writeFileSync(indexPath, html);

console.log('[configdeck] Sub-Store frontend extension injected.');
