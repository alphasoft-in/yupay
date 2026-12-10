import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(__dirname, '../public/runtime-config.js');
const rawUrl = (process.env.API_BASE_URL || '').trim().replace(/\/+$/, '');

let finalUrl = '';
if (rawUrl) {
  finalUrl = rawUrl.endsWith('/api/v1') ? rawUrl : `${rawUrl}/api/v1`;
}

const content = `// Archivo generado en build para apuntar al backend remoto (Render / Railway / VPS)\nwindow.__PIORICO_API_URL__ = ${JSON.stringify(finalUrl)};\n`;
fs.writeFileSync(target, content, 'utf8');
console.log(`[runtime-config] API_BASE_URL = ${finalUrl || '(same-origin /api/v1)'}`);
