// Serves the static web build (dist/) over HTTPS on this machine and the local network, so a phone
// on the same Wi-Fi gets the microphone and camera (browsers allow them only over HTTPS or on localhost).
//
// The certificate is self-signed: the browser warns once, accept it. It is created with openssl
// (bundled with Git for Windows; preinstalled on macOS and most Linux) in .certs/ (gitignored),
// for localhost, 127.0.0.1 and every IPv4 address of this machine, and made again when those change.
//
// Run: npm run serve:https            (builds dist/ first, then serves on https://<ip>:8443)
//      npx tsx scripts/serve-https.ts  (serves the dist/ already built)
// Env: HTTPS_PORT (default 8443), CERT_DAYS (default 30). Flag: --new-cert forces a new certificate.
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';

const ROOT = resolve('dist');
const CERT_DIR = resolve('.certs');
const KEY = join(CERT_DIR, 'key.pem');
const CERT = join(CERT_DIR, 'cert.pem');
const NAMES = join(CERT_DIR, 'names.txt');
const PORT = Number(process.env.HTTPS_PORT || 8443);
const DAYS = Number(process.env.CERT_DAYS || 30);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a!.address);
}

/** Makes a self-signed certificate unless the one in .certs/ already covers these names. */
function ensureCert(ips: string[], force: boolean): void {
  const names = ['DNS:localhost', 'IP:127.0.0.1', ...ips.map((ip) => `IP:${ip}`)].join(',');
  const current = existsSync(NAMES) ? readFileSync(NAMES, 'utf8') : '';
  if (!force && existsSync(KEY) && existsSync(CERT) && current === names) return;
  mkdirSync(CERT_DIR, { recursive: true });
  try {
    execFileSync(
      'openssl',
      [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256',
        '-days', String(DAYS),
        '-keyout', KEY,
        '-out', CERT,
        '-subj', '/CN=annachikadai-local',
        '-addext', `subjectAltName=${names}`,
      ],
      // MSYS_NO_PATHCONV: Git Bash's openssl would otherwise turn "/CN=..." into a Windows path.
      { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
    );
  } catch (e) {
    console.error('Could not create the certificate with openssl. Is openssl on PATH (Git Bash has it)?');
    throw e;
  }
  writeFileSync(NAMES, names);
  console.log(`New self-signed certificate in .certs/ for ${names}`);
}

/** A file under dist/ for this URL, or null (then index.html: the app routes on the client). */
function fileFor(url: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(url.split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  const full = resolve(join(ROOT, path));
  if (full !== ROOT && !full.startsWith(ROOT + sep)) return null; // no ../ out of dist/
  for (const candidate of [full, join(full, 'index.html'), `${full}.html`]) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

if (!existsSync(join(ROOT, 'index.html'))) {
  console.error('dist/index.html not found. Build first: npm run build:web (or use npm run serve:https).');
  process.exit(1);
}

const ips = lanAddresses();
ensureCert(ips, process.argv.includes('--new-cert'));

createServer({ key: readFileSync(KEY), cert: readFileSync(CERT) }, (req, res) => {
  const file = fileFor(req.url || '/') ?? join(ROOT, 'index.html');
  const isHtml = extname(file) === '.html';
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
    // Expo hashes bundle names, so they can be cached; the page itself is always fetched fresh.
    'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=31536000, immutable',
  });
  createReadStream(file).pipe(res);
}).listen(PORT, '0.0.0.0', () => {
  console.log('Serving dist/ over HTTPS (self-signed: accept the browser warning once):');
  for (const host of ['localhost', ...ips]) console.log(`  https://${host}:${PORT}`);
});
