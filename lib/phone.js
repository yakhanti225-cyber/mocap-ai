// Phone mode: a second, HTTPS-only door for devices on the same home network. Off unless started with --phone.
import { execFileSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// only private (home network) IPv4 addresses, never a public one
export function lanAddresses() {
  const score = (name) => /wi-fi|wifi|wlan|wireless/i.test(name) ? 10 : /virtual|vethernet|vpn|tailscale|loopback|vmware|virtualbox/i.test(name) ? -10 : 0;
  return Object.entries(os.networkInterfaces()).sort(([a], [b]) => score(b) - score(a)).flatMap(([, entries]) => entries || [])
    .filter((a) => a && a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))
    .map((a) => a.address);
}

// A phone browser only opens the camera on HTTPS, so make a self-signed certificate for these addresses.
export function certificate(dir, addresses) {
  const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem'), made = path.join(dir, 'for.txt');
  const want = addresses.join(',');
  if (!existsSync(key) || !existsSync(cert) || !existsSync(made) || readFileSync(made, 'utf8') !== want) {
    mkdirSync(dir, { recursive: true });
    const bundled = path.resolve(dir, '..', 'openssl-bin', 'openssl.exe');
    const openssl = [bundled, 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'].find(existsSync) || 'openssl';
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365', '-keyout', key, '-out', cert,
      '-subj', '/CN=mocap-ai', '-addext', `subjectAltName=${addresses.map((a) => `IP:${a}`).join(',')}`], { stdio: 'pipe', env: { ...process.env, ...(existsSync(bundled) ? { OPENSSL_CONF: path.join(path.dirname(bundled), 'openssl.cnf') } : {}) } });
    writeFileSync(made, want);
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

// One code per run. Opening ?k=CODE once stores it in a cookie; wrong guesses are limited.
export function gate(code = randomBytes(5).toString('hex')) {
  const wrong = new Map();
  const same = (value) => typeof value === 'string' && /^[0-9a-f]+$/.test(value) && value.length === code.length && timingSafeEqual(Buffer.from(value), Buffer.from(code));
  const cookie = (req) => /(?:^|;\s*)mocap=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1];
  return {
    code,
    allowed: (req) => same(cookie(req)),
    // returns true when the request was answered here (a sign-in or a refusal)
    signIn(req, res, url) {
      if (same(cookie(req))) return false;
      const who = req.socket.remoteAddress, tries = wrong.get(who) || 0, given = url.searchParams.get('k');
      if (tries < 10 && same(given)) {
        res.writeHead(302, { location: '/', 'set-cookie': `mocap=${code}; Path=/; Secure; HttpOnly; SameSite=Strict` });
        res.end();
        return true;
      }
      if (given) wrong.set(who, tries + 1);
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('ต้องเปิดด้วยลิงก์ที่มีรหัส ดูในหน้าต่างโปรแกรมบนคอม');
      return true;
    },
  };
}
