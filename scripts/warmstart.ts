// Warm start: serves the web app over HTTPS as fast as possible.
//
// Reuses the dist/ already built and the certificate already in .certs/. It rebuilds dist/ only when
// it is missing or older than the app's sources (app/, src/, assets/, public/, app.json, .env*), then
// hands over to scripts/serve-https.ts, which serves https://localhost:8443 and https://<pc-ip>:8443.
//
// Run: npm run warmstart
// Flags: --build forces a rebuild, --new-cert forces a new certificate (passed on to serve-https).
// Env: HTTPS_PORT, CERT_DAYS (see serve-https.ts).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { join, resolve } from 'node:path';

const PORT = Number(process.env.HTTPS_PORT || 8443);
const INDEX = resolve('dist', 'index.html');
const SOURCES = ['app', 'src', 'assets', 'public', 'app.json', 'package.json', 'index.ts'];
const SKIP = new Set(['node_modules', '.git', 'dist']);

/** Newest modification time (ms) of a file, or of any file under a folder. */
function newest(path: string): number {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return 0;
  }
  if (!stat.isDirectory()) return stat.mtimeMs;
  let max = 0;
  for (const entry of readdirSync(path)) {
    if (!SKIP.has(entry)) max = Math.max(max, newest(join(path, entry)));
  }
  return max;
}

function staleReason(): string | null {
  if (process.argv.includes('--build')) return '--build given';
  if (!existsSync(INDEX)) return 'dist/ not built yet';
  const built = statSync(INDEX).mtimeMs;
  // EXPO_PUBLIC_* values are baked into the bundle, so a changed .env also needs a rebuild.
  const envFiles = readdirSync('.').filter((f) => f.startsWith('.env'));
  for (const src of [...SOURCES, ...envFiles]) {
    if (newest(src) > built) return `${src} changed since the last build`;
  }
  return null;
}

function run(cmd: string, args: string[]): void {
  // shell: true so npx / npx.cmd resolve on Windows as well as macOS and Linux.
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const reason = staleReason();
if (reason) {
  console.log(`Building dist/ (${reason})...`);
  run('npx', ['expo', 'export', '-p', 'web']);
} else {
  console.log('dist/ is up to date: skipping the build.');
}

/** True when something already listens on the port (an HTTPS server from an earlier run, usually). */
function portBusy(port: number): Promise<boolean> {
  return new Promise((done) => {
    const probe = createNetServer()
      .once('error', () => done(true))
      .once('listening', () => probe.close(() => done(false)))
      .listen(port, '0.0.0.0');
  });
}

void portBusy(PORT).then((busy) => {
  if (!busy) {
    const passOn = process.argv.slice(2).filter((a) => a !== '--build');
    run('npx', ['tsx', 'scripts/serve-https.ts', ...passOn]);
    return;
  }
  // serve-https.ts reads dist/ from disk on every request, so a server that is already running
  // serves the build above as it is: no restart needed.
  console.log(`Port ${PORT} is already in use; a server there already serves the current dist/.`);
  console.log(`Open https://localhost:${PORT}. To use another port: HTTPS_PORT=8444 npm run warmstart`);
});
