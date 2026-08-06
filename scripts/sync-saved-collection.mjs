import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { assertSafeFolderName, reconcileCollection, text, validateConfig } from './sync-utils.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

function option(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] || '') : fallback;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findChrome(config) {
  const candidates = [
    text(config.chrome_executable),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    `${process.env.LOCALAPPDATA || ''}/Google/Chrome/Application/chrome.exe`,
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  return candidates.find(candidate => fsSync.existsSync(candidate));
}

function collectionCards() {
  const lists = Array.from(document.querySelectorAll('ul')).map(list => ({
    list,
    anchors: Array.from(list.querySelectorAll(':scope > li a[href*="/video/"], :scope > li a[href*="/note/"]')),
  })).filter(candidate => candidate.anchors.length > 0);
  const target = lists.sort((left, right) => right.anchors.length - left.anchors.length)[0];
  return target?.anchors.map(anchor => ({
    href: anchor.getAttribute('href') || '',
    title: anchor.querySelector('p')?.textContent || anchor.querySelector('img')?.getAttribute('alt') || '',
  })) || [];
}

function recordFromCard(card) {
  const matched = String(card.href || '').match(/\/(video|note)\/(\d+)/);
  if (!matched) return null;
  return {
    video_id: matched[2],
    source_url: `https://www.douyin.com/${matched[1]}/${matched[2]}`,
    title: text(card.title),
    content_type: matched[1] === 'video' ? 'video' : 'note',
  };
}

async function displayedFolderCount(page, folderName) {
  const escaped = escapeRegExp(folderName);
  return page.evaluate(({ name, pattern }) => {
    const expression = new RegExp(pattern);
    const label = Array.from(document.querySelectorAll('p')).find(node => node.textContent?.trim() === name);
    let current = label?.parentElement || null;
    for (let depth = 0; current && depth < 4; depth += 1, current = current.parentElement) {
      const match = (current.innerText || '').replace(/\s+/g, ' ').trim().match(expression);
      if (match) return Number(match[1]);
    }
    return null;
  }, { name: folderName, pattern: `^${escaped}\\s*共\\s*(\\d+)\\s*作品$` });
}

async function assertAuthenticated(context) {
  const cookies = await context.cookies('https://www.douyin.com');
  const now = Date.now() / 1000;
  const authCookie = cookies.find(cookie => ['sessionid', 'sessionid_ss', 'sid_tt'].includes(cookie.name)
    && cookie.value
    && (cookie.expires <= 0 || cookie.expires > now));
  if (!authCookie) throw new Error('No valid Douyin session cookie was saved. Complete the browser login before pressing Enter.');
  return authCookie.name;
}

async function waitForEnter() {
  process.stdout.write('Sign in to Douyin in the browser, then press Enter here to validate and save the session.\n');
  process.stdin.resume();
  await once(process.stdin, 'data');
}

async function saveDiagnostics({ page, error, config, label }) {
  const safeLabel = label ? assertSafeFolderName(label).replace(/\s+/gu, '_') : 'login';
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  const directory = path.join(config.data_dir, 'runtime', 'failures', `${stamp}-${safeLabel}`);
  await fs.mkdir(directory, { recursive: true });
  const writes = [fs.writeFile(path.join(directory, 'error.json'), JSON.stringify({
    occurred_at: new Date().toISOString(),
    message: error.message,
    stack: error.stack || '',
  }, null, 2) + '\n', 'utf8')];
  if (page) {
    writes.push(page.screenshot({ path: path.join(directory, 'page.png'), fullPage: true }).catch(() => {}));
    writes.push(page.content().then(html => fs.writeFile(path.join(directory, 'page.html'), html, 'utf8')).catch(() => {}));
  }
  await Promise.all(writes);
  return directory;
}

const configPath = option('--config');
const requestedFolder = option('--folder');
const loginMode = process.argv.includes('--login');
if (!configPath) throw new Error('Usage: node sync-saved-collection.mjs --config <path> [--folder <name> | --login]');
if (!loginMode && !requestedFolder) throw new Error('A saved folder name is required unless --login is used.');

let context;
let page;
let config;
let folderName;
try {
  config = validateConfig(JSON.parse(await fs.readFile(configPath, 'utf8')));
  folderName = loginMode ? '' : assertSafeFolderName(requestedFolder);
  if (!loginMode && !config.folders.includes(folderName)) {
    throw new Error(`Saved folder is not listed in the private config: ${folderName}`);
  }
  const chromePath = findChrome(config);
  if (!chromePath) throw new Error('Chrome or Edge was not found. Set chrome_executable in the private config if necessary.');

  context = await chromium.launchPersistentContext(config.profile_dir, {
    executablePath: chromePath,
    headless: loginMode ? false : config.headless !== false,
    viewport: { width: 1280, height: 900 },
    args: ['--disable-blink-features=AutomationControlled', `--profile-directory=${text(config.profile_name) || 'Default'}`],
  });
  page = context.pages()[0] || await context.newPage();
  await page.goto(config.source_page, { waitUntil: 'domcontentloaded', timeout: 60000 });

  if (loginMode) {
    await waitForEnter();
    const authCookie = await assertAuthenticated(context);
    process.stdout.write(JSON.stringify({ status: 'login_saved', profile_dir: config.profile_dir, auth_cookie: authCookie }) + '\n');
  } else {
    await assertAuthenticated(context);
    await page.waitForTimeout(1500);
    const folder = page.getByText(folderName, { exact: true });
    if (await folder.count() !== 1) throw new Error(`Saved collection folder was not uniquely found: ${folderName}`);

    const declaredCount = await displayedFolderCount(page, folderName);
    await folder.click();
    await page.waitForTimeout(1200);

    const seen = new Map();
    let unchangedRounds = 0;
    let previousCount = 0;
    for (let round = 0; round < config.max_scrolls && unchangedRounds < 3; round += 1) {
      for (const card of await page.evaluate(collectionCards)) {
        const record = recordFromCard(card);
        if (record) seen.set(record.video_id, record);
      }
      if (declaredCount !== null && seen.size >= declaredCount) break;
      if (seen.size === previousCount) unchangedRounds += 1;
      else {
        unchangedRounds = 0;
        previousCount = seen.size;
      }
      if (round + 1 < config.max_scrolls && unchangedRounds < 3) {
        await page.evaluate(() => {
          const list = Array.from(document.querySelectorAll('ul'))
            .map(node => ({ node, count: node.querySelectorAll(':scope > li a[href*="/video/"], :scope > li a[href*="/note/"]').length }))
            .sort((left, right) => right.count - left.count)[0]?.node;
          let current = list?.parentElement || null;
          while (current && current.scrollHeight - current.clientHeight < 500) current = current.parentElement;
          (current || document.scrollingElement)?.scrollBy(0, 1700);
        });
        await page.waitForTimeout(900);
      }
    }

    const manifestPath = path.join(config.data_dir, 'collections', folderName, 'videos.json');
    const existing = fsSync.existsSync(manifestPath)
      ? JSON.parse(await fs.readFile(manifestPath, 'utf8'))
      : { folder_name: folderName, source_page: config.source_page, videos: [] };
    const result = reconcileCollection(existing, {
      folderName,
      sourcePage: config.source_page,
      declaredCount,
      discovered: [...seen.values()],
    });
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    const temporaryPath = `${manifestPath}.${process.pid}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(result.manifest, null, 2) + '\n', 'utf8');
    await fs.rename(temporaryPath, manifestPath);
    process.stdout.write(JSON.stringify({ ...result.summary, manifest: manifestPath }) + '\n');
  }
} catch (error) {
  const diagnostics = config ? await saveDiagnostics({ page, error, config, label: folderName }) : null;
  if (diagnostics) throw new Error(`${error.message}\nDiagnostics saved to: ${diagnostics}`);
  throw error;
} finally {
  if (context) await context.close();
}
