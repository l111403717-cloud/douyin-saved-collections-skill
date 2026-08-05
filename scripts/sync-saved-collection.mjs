import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

function option(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] || '') : fallback;
}

function text(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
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
    return 0;
  }, { name: folderName, pattern: `^${escaped}\\s*共\\s*(\\d+)\\s*作品$` });
}

async function waitForEnter() {
  process.stdout.write('Sign in to Douyin in the browser, then press Enter here to finish.\n');
  process.stdin.resume();
  await once(process.stdin, 'data');
}

const configPath = option('--config');
const folderName = text(option('--folder'));
const loginMode = process.argv.includes('--login');
if (!configPath) throw new Error('Usage: node sync-saved-collection.mjs --config <path> [--folder <name> | --login]');
if (!loginMode && !folderName) throw new Error('A saved folder name is required unless --login is used.');

const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
if (!text(config.profile_dir)) throw new Error('Config profile_dir is required.');
if (!text(config.data_dir)) throw new Error('Config data_dir is required.');
const chromePath = findChrome(config);
if (!chromePath) throw new Error('Chrome or Edge was not found. Set chrome_executable in the private config if necessary.');

const sourcePage = text(config.source_page) || 'https://www.douyin.com/user/self?from_tab_name=main&showSubTab=favorite_folder&showTab=favorite_collection';
const context = await chromium.launchPersistentContext(path.resolve(config.profile_dir), {
  executablePath: chromePath,
  headless: loginMode ? false : config.headless !== false,
  viewport: { width: 1280, height: 900 },
  args: ['--disable-blink-features=AutomationControlled', `--profile-directory=${text(config.profile_name) || 'Default'}`],
});

try {
  const page = context.pages()[0] || await context.newPage();
  await page.goto(sourcePage, { waitUntil: 'domcontentloaded', timeout: 60000 });
  if (loginMode) {
    await waitForEnter();
    process.stdout.write(JSON.stringify({ status: 'login_saved', profile_dir: path.resolve(config.profile_dir) }) + '\n');
  } else {
    await page.waitForTimeout(1500);
    const folder = page.getByText(folderName, { exact: true });
    if (await folder.count() !== 1) throw new Error(`Saved collection folder was not uniquely found: ${folderName}`);

    const declaredCount = await displayedFolderCount(page, folderName);
    await folder.click();
    await page.waitForTimeout(1200);

    const seen = new Map();
    let unchangedRounds = 0;
    let previousCount = 0;
    const maxScrolls = Math.max(1, Math.min(25, Number(config.max_scrolls) || 12));
    for (let round = 0; round < maxScrolls && unchangedRounds < 3; round += 1) {
      for (const card of await page.evaluate(collectionCards)) {
        const record = recordFromCard(card);
        if (record) seen.set(record.video_id, record);
      }
      if (declaredCount > 0 && seen.size >= declaredCount) break;
      if (seen.size === previousCount) unchangedRounds += 1;
      else {
        unchangedRounds = 0;
        previousCount = seen.size;
      }
      if (round + 1 < maxScrolls && unchangedRounds < 3) {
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

    if (!seen.size) throw new Error(`No video or note cards were found in collection: ${folderName}`);
    const dataDir = path.resolve(config.data_dir);
    const manifestPath = path.join(dataDir, 'collections', folderName, 'videos.json');
    const existing = fsSync.existsSync(manifestPath)
      ? JSON.parse(await fs.readFile(manifestPath, 'utf8'))
      : { folder_name: folderName, source_page: sourcePage, videos: [] };
    const knownById = new Map((existing.videos || []).map(item => [String(item.video_id), item]));
    const discovered = [...seen.values()];
    const added = discovered.filter(item => !knownById.has(item.video_id));
    const retained = (existing.videos || []).filter(item => !seen.has(String(item.video_id)));
    const now = new Date().toISOString();
    const updated = {
      ...existing,
      folder_name: folderName,
      source_page: sourcePage,
      collected_at: now,
      last_synced_at: now,
      last_sync_visible_count: discovered.length,
      expected_count: declaredCount || discovered.length,
      collected_count: discovered.length + retained.length,
      missing_count: Math.max(0, (declaredCount || discovered.length) - discovered.length),
      videos: [
        ...discovered.map(item => ({
          ...knownById.get(item.video_id),
          ...item,
          folder_name: folderName,
          discovered_at: knownById.get(item.video_id)?.discovered_at || now,
          last_seen_at: now,
        })),
        ...retained,
      ],
    };
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    const temporaryPath = `${manifestPath}.${process.pid}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(updated, null, 2) + '\n', 'utf8');
    await fs.rename(temporaryPath, manifestPath);
    process.stdout.write(JSON.stringify({
      folder: folderName,
      discovered_count: discovered.length,
      added_count: added.length,
      added_ids: added.map(item => item.video_id),
      expected_count: updated.expected_count,
      missing_count: updated.missing_count,
      manifest: manifestPath,
    }) + '\n');
  }
} finally {
  await context.close();
}
