import express from 'express';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import account from './api/account.js';
import adminGrowth from './api/admin-growth.js';
import age from './api/age.js';
import atlas from './api/atlas.js';
import firebaseAuth from './api/firebase-auth.js';
import match from './api/match.js';
import mediaCleanup from './api/media-cleanup.js';
import pseudonym from './api/pseudonym.js';
import room from './api/room.js';
import signals from './api/signals.js';
import stardust from './api/stardust.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');

// Keep this table aligned with the active (non-underscore) Vercel functions.
const API_ROUTES = new Map([
  ['/api/account', account],
  ['/api/admin-growth', adminGrowth],
  ['/api/age', age],
  ['/api/atlas', atlas],
  ['/api/firebase-auth', firebaseAuth],
  ['/api/match', match],
  ['/api/media-cleanup', mediaCleanup],
  ['/api/pseudonym', pseudonym],
  ['/api/room', room],
  ['/api/signals', signals],
  ['/api/stardust', stardust],
]);

const PERMANENT_REDIRECTS = new Map([
  ['/anonymous-wlw-chat.html', '/anonymous-wlw-chat'],
  ['/sapphic-community-philippines.html', '/sapphic-community-philippines'],
  ['/wlw-dating-philippines.html', '/wlw-dating-philippines'],
  ['/wlw-sapphic-guide.html', '/wlw-sapphic-guide'],
  ['/index.html', '/'],
]);

const SEO_REWRITES = new Map([
  ['/anonymous-wlw-chat', '/anonymous-wlw-chat.html'],
  ['/sapphic-community-philippines', '/sapphic-community-philippines.html'],
  ['/wlw-dating-philippines', '/wlw-dating-philippines.html'],
  ['/wlw-sapphic-guide', '/wlw-sapphic-guide.html'],
]);

const APP_REWRITES = new Set([
  '/admin', '/admin/', '/signals', '/signals/', '/atlas', '/atlas/', '/about', '/about/', '/purity-test', '/purity-test/',
]);

const CSP = "default-src 'self'; script-src 'self' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/ https://apis.google.com https://www.googletagmanager.com https://vercel.live https://cdnjs.buymeacoffee.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com https://cdn.buymeacoffee.com; img-src 'self' data: blob: https://*.giphy.com https://www.gstatic.com https://vercel.live https://vercel.com https://*.google-analytics.com https://*.googletagmanager.com https://cdn.buymeacoffee.com https://basemaps.cartocdn.com https://*.basemaps.cartocdn.com; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://www.google.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://vercel.live wss://ws-us3.pusher.com; frame-src 'self' https://queerspaceph.com https://www.queerspaceph.com https://www.google.com/recaptcha/ https://recaptcha.google.com https://*.firebaseapp.com https://vercel.live https://www.buymeacoffee.com https://buymeacoffee.com; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; upgrade-insecure-requests";

function setVercelHeaders(req, res) {
  const pathname = new URL(req.originalUrl || req.url, 'http://localhost').pathname;
  // vercel.json has a separate, deliberately smaller rule for the Firebase helper namespace.
  if (!pathname.startsWith('/__/')) {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  } else {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  }

  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  } else if (['/signals', '/atlas'].includes(pathname) || pathname.startsWith('/api/')) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
}

function queryObject(searchParams) {
  const query = Object.create(null);
  for (const [key, value] of searchParams) {
    if (Object.hasOwn(query, key)) query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
    else query[key] = value;
  }
  return query;
}

async function readRequestBody(req) {
  if (['GET', 'HEAD'].includes(req.method)) return undefined;
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    // Vercel's function request limit is 4.5 MB; allow a little framing overhead here.
    if (total > 5 * 1024 * 1024) {
      const error = new Error('request_entity_too_large');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!total) return undefined;
  const raw = Buffer.concat(chunks);
  const contentType = (req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType === 'application/json' || contentType.endsWith('+json')) {
    try { return JSON.parse(raw.toString('utf8')); }
    catch {
      const error = new Error('invalid_json');
      error.statusCode = 400;
      throw error;
    }
  }
  if (contentType === 'application/x-www-form-urlencoded') {
    return queryObject(new URLSearchParams(raw.toString('utf8')));
  }
  return raw;
}

function makeApiResponse(res) {
  return {
    status(code) {
      res.statusCode = code;
      return this;
    },
    setHeader(name, value) { res.setHeader(name, value); return this; },
    getHeader(name) { return res.getHeader(name); },
    json(body) {
      if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(body));
      return this;
    },
    end(body) { res.end(body); return this; },
  };
}

function publicRequestUrl(req, rewrittenPath = req.originalUrl) {
  const host = req.headers.host || 'localhost';
  const proto = req.headers['x-forwarded-proto']?.split(',')[0]?.trim() || req.protocol || 'http';
  return `${proto}://${host}${rewrittenPath}`;
}

function authProxyUrl(req, pathname) {
  // Match Vercel's /__/auth/:path* and /__/firebase/:path* rewrites.
  let proxyPath;
  try {
    proxyPath = decodeURIComponent(pathname.slice(1));
    if (proxyPath === '__/auth' || proxyPath === '__/firebase') proxyPath += '/';
  }
  catch { return null; }
  if (!/^__\/(auth|firebase)\/[A-Za-z0-9._\-/]*$/.test(proxyPath) || proxyPath.includes('..')) return null;
  const incoming = new URL(req.originalUrl, 'http://localhost');
  incoming.searchParams.set('p', proxyPath);
  const query = incoming.searchParams.toString();
  return publicRequestUrl(req, `/api/firebase-auth?${query}`);
}

async function dispatchFetchHandler(req, res, handler, requestUrl) {
  const body = await readRequestBody(req);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined && !['connection', 'content-length', 'host'].includes(name.toLowerCase())) {
      headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
    }
  }
  const request = new Request(requestUrl, {
    method: req.method,
    headers,
    ...(body !== undefined ? { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {}),
  });
  const response = await handler(request);
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  const cookies = response.headers.getSetCookie?.();
  if (cookies?.length) res.setHeader('set-cookie', cookies);
  if (req.method === 'HEAD' || response.status === 204 || response.status === 304) return res.end();
  res.end(Buffer.from(await response.arrayBuffer()));
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => { setVercelHeaders(req, res); next(); });

  app.use(async (req, res, next) => {
    try {
      const incoming = new URL(req.originalUrl, 'http://localhost');
      const { pathname } = incoming;

      const redirect = PERMANENT_REDIRECTS.get(pathname);
      if (redirect) {
        res.status(308).setHeader('Location', `${redirect}${incoming.search}`);
        return res.end();
      }

      if (pathname === '/__/auth' || pathname.startsWith('/__/auth/') || pathname === '/__/firebase' || pathname.startsWith('/__/firebase/')) {
        const requestUrl = authProxyUrl(req, pathname);
        if (!requestUrl) return res.status(404).send('Not found');
        return await dispatchFetchHandler(req, res, firebaseAuth, requestUrl);
      }

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        const apiPath = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
        const handler = API_ROUTES.get(apiPath);
        if (!handler) return res.status(404).json({ error: 'not_found' });
        if (handler === firebaseAuth) {
          return await dispatchFetchHandler(req, res, firebaseAuth, publicRequestUrl(req));
        }
        const body = await readRequestBody(req);
        const parsed = new URL(req.originalUrl, 'http://localhost');
        const apiReq = {
          method: req.method,
          url: req.originalUrl,
          headers: req.headers,
          query: queryObject(parsed.searchParams),
          body,
        };
        return await handler(apiReq, makeApiResponse(res));
      }

      const seoPath = SEO_REWRITES.get(pathname);
      if (seoPath) return await sendStatic(req, res, seoPath);

      if (APP_REWRITES.has(pathname)) return await sendStatic(req, res, '/index.html');
      if (pathname === '/') return await sendStatic(req, res, '/index.html');

      const filePath = safeDistPath(pathname);
      if (filePath) {
        try { await readFile(filePath); return await sendStatic(req, res, pathname); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }

      return await sendStatic(req, res, '/404.html', 404);
    } catch (error) {
      if (res.headersSent) return res.destroy(error);
      const status = Number(error?.statusCode) || 500;
      if (status >= 500) console.error('[Cloud Run adapter]', error);
      return res.status(status).json({ error: status >= 500 ? 'internal_error' : error.message || 'request_failed' });
    }
  });

  return app;
}

function safeDistPath(pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\0') || decoded.split('/').includes('..')) return null;
  const target = path.resolve(DIST, `.${decoded}`);
  return target.startsWith(`${DIST}${path.sep}`) || target === path.join(DIST, 'index.html') ? target : null;
}

async function sendStatic(req, res, urlPath, status = 200) {
  const pathname = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = safeDistPath(pathname);
  if (!filePath) return res.status(404).end();

  // Match Vercel's static asset caching intent: fingerprinted Vite assets are immutable;
  // HTML, PWA entry points and non-fingerprinted files must revalidate.
  if (/^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\./.test(pathname)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (/\.html?$|\/sw\.js$|\/registerSW\.js$|manifest(?:\.webmanifest|\.json)$/.test(pathname)) {
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  }

  return new Promise((resolve) => {
    res.statusCode = status;
    res.sendFile(filePath, (error) => {
      if (!error) return resolve();
      if (res.headersSent) return resolve(res.destroy(error));
      res.status(error.statusCode || 500).end();
      resolve();
    });
  });
}

export function startServer({ port = Number(process.env.PORT) || 8080, host = '0.0.0.0' } = {}) {
  const server = createServer(createApp());
  server.listen(port, host, () => console.log(`QUEERSPACE Cloud Run adapter listening on ${host}:${port}`));
  const shutdown = (signal) => {
    console.log(`Received ${signal}; shutting down HTTP server`);
    server.close((error) => {
      if (error) { console.error('Graceful shutdown failed', error); process.exitCode = 1; }
    });
    const forceExit = setTimeout(() => server.closeAllConnections(), 8_000);
    forceExit.unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startServer();
