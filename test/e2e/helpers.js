'use strict';
// Shared end-to-end harness: launches Edge with the extension loaded,
// serves deterministic YouTube fixtures over local HTTPS, and seeds
// extension storage through a real extension page.
//
// Why local HTTPS: the sandbox has no outbound network, so navigation to
// the real youtube.com aborts. The fixture server listens on 127.0.0.1:443
// and Edge is launched with --host-resolver-rules mapping youtube hosts to
// localhost plus --ignore-certificate-errors (self-signed fixture cert).
// Manifest `matches` still see the real https://www.youtube.com/* origins,
// so genuine content-script injection is exercised.
//
// Contract: extension-dir agnostic via EXT_DIR (default: repo root). All
// waits poll with timeouts; nothing asserts on fixed sleeps.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const childProcess = require('node:child_process');
const puppeteer = require('puppeteer-core');

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const EXT_DIR = process.env.EXT_DIR || REPO_ROOT;
const OUT_DIR = path.join(__dirname, '.out');
const CERT_DIR = path.join(__dirname, '.certs');

const BLOCKED_VIDEO_ID = 'e2eblocked01';
const CLEAN_VIDEO_ID = 'e2eclean01';

function outDir() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  return OUT_DIR;
}

// Polls page-side fn(arg) until truthy. The optional 4th parameter is
// forwarded into the page function (e.g. an expected count captured at
// call time, avoiding closure staleness across navigations).
async function poll(page, fn, { timeoutMs = 8000, message = 'condition' } = {}, arg) {
  const start = Date.now();
  for (;;) {
    const ok = await page.evaluate(fn, arg).catch(() => false);
    if (ok) return;
    if (Date.now() - start > timeoutMs) throw new Error(`e2e timeout: ${message}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

// Generates (once) a local CA-less cert for the fixture server.
function ensureCert() {
  const keyPath = path.join(CERT_DIR, 'key.pem');
  const certPath = path.join(CERT_DIR, 'cert.pem');
  fs.mkdirSync(CERT_DIR, { recursive: true });
  if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
    childProcess.execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048',
      '-keyout', keyPath, '-out', certPath,
      '-days', '7', '-nodes', '-subj', '/CN=www.youtube.com',
      '-addext', 'subjectAltName=DNS:www.youtube.com,DNS:youtube.com,DNS:m.youtube.com,DNS:i.ytimg.com',
    ], { stdio: 'ignore' });
  }
  return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
}

async function launchBrowser() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratio-e2e-'));
  const headed = !!process.env.E2E_HEADED;
  const browser = await puppeteer.launch({
    executablePath: EDGE_PATH,
    headless: headed ? false : 'new',
    args: [
      `--user-data-dir=${userDataDir}`,
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      // Route all DNS to the local fixture server (specific MAP entries
      // are ignored by this Edge build; the wildcard works) and silence
      // startup network so the extension registers immediately.
      '--host-resolver-rules=MAP * 127.0.0.1',
      '--disable-background-networking',
      '--ignore-certificate-errors',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-component-update',
      '--disable-dev-shm-usage',
      '--window-size=1280,900',
    ],
  });
  return { browser, userDataDir };
}

async function closeBrowser(ctx) {
  try {
    await ctx.browser.close();
  } catch (e) {}
  try {
    fs.rmSync(ctx.userDataDir, { recursive: true, force: true });
  } catch (e) {}
}

// Finds the extension id via its service-worker target.
async function extensionId(browser, timeoutMs = 20000) {
  const start = Date.now();
  for (;;) {
    const targets = browser.targets();
    for (const t of targets) {
      const url = t.url();
      const m = /^chrome-extension:\/\/([a-p]{32})\//.exec(url);
      if (m) return m[1];
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error('e2e timeout waiting for extension service worker target');
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

function extUrl(id, p) {
  return `chrome-extension://${id}/${p}`;
}

function watchErrors(page) {
  const state = { pageErrors: [], consoleErrors: [], resourceErrors: [] };
  page.on('pageerror', (e) => state.pageErrors.push(String((e && e.message) || e)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/^Failed to load resource/i.test(text)) {
      state.resourceErrors.push(text + ' <- ' + ((m.location() && m.location().url) || ''));
    } else {
      state.consoleErrors.push(text);
    }
  });
  page.on('response', (res) => {
    if (res.status() >= 400) state.resourceErrors.push(res.status() + ' ' + res.url());
  });
  return state;
}

function failOnErrors(state, where) {
  const problems = [...state.pageErrors, ...state.consoleErrors];
  if (problems.length) throw new Error(`e2e ${where}: extension page errors:\n${problems.join('\n')}`);
  if (state.resourceErrors.length) {
    throw new Error(`e2e ${where}: resource errors (see report):\n${state.resourceErrors.join('\n')}`);
  }
}

// --- Fixtures ------------------------------------------------------------
// Cards are ordered blocked-first so a correct weighted reorder must move
// Tech cards (weight 75) to the front; source order is the worst case.

function homeCard(videoId, title, channel) {
  return `<ytd-rich-item-renderer><a id="thumbnail" href="/watch?v=${videoId}"></a>` +
    `<a id="video-title-link" href="/watch?v=${videoId}">${title}</a>` +
    `<ytd-channel-name><span id="text">${channel}</span></ytd-channel-name></ytd-rich-item-renderer>`;
}

function homeFixture() {
  const cards = [];
  for (let i = 1; i <= 8; i++) cards.push(homeCard(`vid-b${i}`, `e2e-blocked video ${i}`, 'Blocked Channel'));
  for (let i = 1; i <= 4; i++) cards.push(homeCard(`vid-c${i}`, `e2e-cook recipe ${i} dinner`, 'Cook Channel'));
  for (let i = 1; i <= 12; i++) cards.push(homeCard(`vid-t${i}`, `e2e-tech javascript tutorial ${i}`, 'Tech Channel'));
  return `<html><head><title>YouTube</title><style>ytd-rich-item-renderer{display:inline-block;box-sizing:border-box;width:300px;margin:0 8px 24px 8px;vertical-align:top}</style></head><body>` +
    `<ytd-rich-grid-renderer><div id="contents">${cards.join('')}<ytd-continuation-item-renderer></ytd-continuation-item-renderer></div></ytd-rich-grid-renderer></body></html>`;
}

function searchFixture() {
  const card = (tag, videoId, title, channel) =>
    `<${tag}><a id="thumbnail" href="/watch?v=${videoId}"></a>` +
    `<a id="video-title-link" href="/watch?v=${videoId}">${title}</a>` +
    `<ytd-channel-name><span id="text">${channel}</span></ytd-channel-name></${tag}>`;
  // 3 tech + 1 cook matches the 75/25 seed weights, so strict-ratio
  // composition emits every eligible card and only the blocked one hides.
  const cards = [
    card('ytd-video-renderer', 'vid-b1', 'e2e-blocked video 1', 'Blocked Channel'),
    card('ytd-video-renderer', 'vid-t1', 'e2e-tech javascript tutorial 1', 'Tech Channel'),
    card('ytd-video-renderer', 'vid-t2', 'e2e-tech javascript tutorial 2', 'Tech Channel'),
    card('ytd-video-renderer', 'vid-c1', 'e2e-cook recipe 1 dinner', 'Cook Channel'),
    card('ytd-video-renderer', 'vid-t3', 'e2e-tech javascript tutorial 3', 'Tech Channel'),
  ].join('');
  // Doubles as the targeted-supply fetch response: no ytInitialData markers,
  // so the supply parser yields zero candidates (no real network either way).
  return `<html><head><title>Search - YouTube</title></head><body>` +
    `<ytd-search><div id="contents">${cards}</div></ytd-search></body></html>`;
}

function playerScript(videoId, title, channel) {
  const payload = JSON.stringify({
    videoDetails: {
      videoId, title, shortDescription: `${title} description e2e`,
      author: channel, channelId: 'UCe2e000000000000000001',
    },
  });
  return `<script>var ytInitialPlayerResponse = ${payload};</script>`;
}

function sidebarHtml() {
  const card = (videoId, title, channel) =>
    `<ytd-compact-video-renderer><a id="thumbnail" href="/watch?v=${videoId}"></a>` +
    `<a id="video-title-link" href="/watch?v=${videoId}">${title}</a>` +
    `<ytd-channel-name><span id="text">${channel}</span></ytd-channel-name></ytd-compact-video-renderer>`;
  const cards = [
    card('vid-b1', 'e2e-blocked video 1', 'Blocked Channel'),
    card('vid-t1', 'e2e-tech javascript tutorial 1', 'Tech Channel'),
    card('vid-c1', 'e2e-cook recipe 1 dinner', 'Cook Channel'),
    card('vid-t2', 'e2e-tech javascript tutorial 2', 'Tech Channel'),
  ].join('');
  return `<div id="related"><ytd-watch-next-secondary-results-renderer>` +
    `<div id="items">${cards}</div></ytd-watch-next-secondary-results-renderer></div>`;
}

function watchFixture(videoId) {
  const blocked = videoId === BLOCKED_VIDEO_ID;
  const title = blocked ? 'e2e-blocked forbidden video' : 'e2e-tech javascript tutorial clean';
  const channel = blocked ? 'Blocked Channel' : 'Tech Channel';
  return `<html><head><title>${title} - YouTube</title></head><body>` +
    playerScript(videoId, title, channel) +
    `<ytd-watch-metadata><h1>${title}</h1><div id="owner"><ytd-channel-name><a>${channel}</a></ytd-channel-name></div></ytd-watch-metadata>` +
    `<video></video>${sidebarHtml()}</body></html>`;
}

// Search response for the keyword the "Nature" test category owns: a real
// ytInitialData payload so targetedSupply can classify and inject results.
function natureSearchFixture() {
  const renderer = (videoId, title) => ({
    videoRenderer: {
      videoId,
      title: { runs: [{ text: title }] },
      ownerText: { runs: [{ text: 'Nature Channel' }] },
    },
  });
  const data = { contents: [renderer('e2enature01', 'e2e-nature wild forest 1'), renderer('e2enature02', 'e2e-nature wild river 2')] };
  return `<html><head><title>Search - YouTube</title></head><body>` +
    `<script>var ytInitialData = ${JSON.stringify(data)};</script></body></html>`;
}

function fixtureForUrl(url) {
  const u = new URL(url);
  if (u.pathname === '/' || u.pathname === '/index.html') return homeFixture();
  if (u.pathname === '/results' && u.searchParams.get('search_query') === 'e2e-nature') return natureSearchFixture();
  if (u.pathname === '/results') return searchFixture();
  if (u.pathname === '/watch') return watchFixture(u.searchParams.get('v') || CLEAN_VIDEO_ID);
  return '<html><head><title>YouTube</title></head><body></body></html>';
}

// 1x1 transparent PNG: placeholder for injected-card thumbnails
// (adapter.createCard loads https://i.ytimg.com/vi/<id>/hqdefault.jpg).
const PLACEHOLDER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

// Serves fixtures over local HTTPS on 127.0.0.1:443 (see module contract).
// Returns { close() }. youtube hosts get fixture HTML, i.ytimg.com gets a
// placeholder thumbnail; anything else 404s.
function startFixtureServer() {
  const { key, cert } = ensureCert();
  const server = https.createServer({ key, cert }, (req, res) => {
    const host = (req.headers.host || '').split(':')[0];
    if (host === 'i.ytimg.com') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PLACEHOLDER_PNG.length });
      res.end(PLACEHOLDER_PNG);
      return;
    }
    if (!/^(www\.|m\.)?youtube\.com$/.test(host)) {
      if (process.env.E2E_DEBUG) console.error(`[fixture] 404 ${host}${req.url}`);
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('no such fixture host');
      return;
    }
    const body = fixtureForUrl(`https://${host}${req.url}`);
    if (process.env.E2E_DEBUG) console.error(`[fixture] 200 ${host}${req.url}`);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(443, '127.0.0.1', () => resolve({
      close: () => new Promise((r) => {
        try { server.closeAllConnections(); } catch (e) {}
        server.close(r);
      }),
    }));
  });
}

// Seeds storage through a real extension page (popup/options context has
// __Ratio.core.storage + model loaded). Overwrites onInstalled defaults.
async function seedStorage(extPage, categoriesOverride) {
  await extPage.evaluate((override) => {
    const { model, storage } = globalThis.__Ratio.core;
    const profile = {
      id: 'e2e-profile',
      name: 'E2E',
      categories: override || [
        { id: 'e2e-tech', name: 'Tech', color: '#ff0000', weight: 75, rules: [{ type: 'keyword', value: 'e2e-tech' }] },
        { id: 'e2e-cook', name: 'Cook', color: '#00ff00', weight: 25, rules: [{ type: 'keyword', value: 'e2e-cook' }] },
      ],
      otherWeight: 0,
      blockList: [{ type: 'keyword', value: 'e2e-blocked' }],
    };
    const settings = model.createDefaultSettings(profile.id);
    settings.paused = false;
    return (async () => {
      await storage.storageSet('profile:' + profile.id, profile);
      await storage.saveProfileIndexEntry(profile.id, profile.name);
      await storage.storageSet('settings', settings);
    })();
  }, categoriesOverride);
}

async function readStorage(extPage, key) {
  return extPage.evaluate((k) => globalThis.__Ratio.core.storage.storageGet(k), key);
}

async function setPaused(extPage, paused) {
  await extPage.evaluate((p) => (async () => {
    const { storage } = globalThis.__Ratio.core;
    const settings = await storage.storageGet('settings');
    settings.paused = p;
    await storage.storageSet('settings', settings);
  })(), paused);
}

module.exports = {
  EDGE_PATH, EXT_DIR, REPO_ROOT, BLOCKED_VIDEO_ID, CLEAN_VIDEO_ID,
  outDir, poll, launchBrowser, closeBrowser, extensionId, extUrl,
  watchErrors, failOnErrors, startFixtureServer, seedStorage, readStorage, setPaused,
};
