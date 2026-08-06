import path from 'node:path';

export const DEFAULT_SOURCE_PAGE = 'https://www.douyin.com/user/self?from_tab_name=main&showSubTab=favorite_folder&showTab=favorite_collection';

export function text(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function assertSafeFolderName(value) {
  const name = text(value).normalize('NFC');
  if (!name || name === '.' || name === '..') throw new Error('Saved folder names must not be empty or dot paths.');
  if (/[<>:"/\\|?*\u0000-\u001F]/u.test(name) || /[. ]$/u.test(name)) {
    throw new Error(`Saved folder name contains Windows-unsafe characters: ${name}`);
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu.test(name)) {
    throw new Error(`Saved folder name is a reserved Windows device name: ${name}`);
  }
  return name;
}

function comparablePath(value) {
  return path.resolve(value).replace(/[\\/]+$/u, '').toLocaleLowerCase('en-US');
}

function pathsOverlap(left, right) {
  const a = comparablePath(left);
  const b = comparablePath(right);
  return a === b || a.startsWith(`${b}${path.sep}`) || b.startsWith(`${a}${path.sep}`);
}

export function validateConfig(rawConfig, environment = process.env) {
  if (!rawConfig || typeof rawConfig !== 'object') throw new Error('Config must be a JSON object.');
  const sourcePage = text(rawConfig.source_page) || DEFAULT_SOURCE_PAGE;
  let sourceUrl;
  try {
    sourceUrl = new URL(sourcePage);
  } catch {
    throw new Error('source_page must be a valid URL.');
  }
  const host = sourceUrl.hostname.toLocaleLowerCase('en-US');
  if (sourceUrl.protocol !== 'https:' || !(host === 'douyin.com' || host.endsWith('.douyin.com')) || sourceUrl.username || sourceUrl.password) {
    throw new Error('source_page must be an HTTPS Douyin URL without embedded credentials.');
  }

  const profileDir = text(rawConfig.profile_dir);
  const dataDir = text(rawConfig.data_dir);
  if (!profileDir || !dataDir) throw new Error('Config profile_dir and data_dir are required.');
  const localAppData = environment.LOCALAPPDATA || '';
  const ordinaryProfiles = [
    localAppData && path.join(localAppData, 'Google', 'Chrome', 'User Data'),
    localAppData && path.join(localAppData, 'Microsoft', 'Edge', 'User Data'),
  ].filter(Boolean);
  if (ordinaryProfiles.some(candidate => pathsOverlap(profileDir, candidate))) {
    throw new Error('profile_dir must be a dedicated profile directory, not an ordinary Chrome or Edge profile.');
  }

  const folders = Array.isArray(rawConfig.folders) ? rawConfig.folders.map(assertSafeFolderName) : [];
  if (!folders.length) throw new Error('Config folders must contain at least one saved folder name.');
  const seen = new Set();
  for (const folder of folders) {
    const key = folder.toLocaleLowerCase('zh-CN');
    if (seen.has(key)) throw new Error(`Duplicate saved folder name: ${folder}`);
    seen.add(key);
  }

  return {
    ...rawConfig,
    source_page: sourceUrl.toString(),
    profile_dir: path.resolve(profileDir),
    data_dir: path.resolve(dataDir),
    folders,
    max_scrolls: Math.max(1, Math.min(25, Number(rawConfig.max_scrolls) || 12)),
  };
}

export function reconcileCollection(existing, options) {
  const folderName = assertSafeFolderName(options.folderName);
  const discovered = options.discovered || [];
  const declaredCount = Number.isInteger(options.declaredCount) ? options.declaredCount : null;
  const isComplete = declaredCount !== null && declaredCount === discovered.length;
  const now = options.now || new Date().toISOString();
  const knownById = new Map((existing.videos || []).map(item => [String(item.video_id), item]));
  const seenIds = new Set(discovered.map(item => String(item.video_id)));
  const newlyAdded = discovered.filter(item => !knownById.has(String(item.video_id)));
  const visible = discovered.map(item => {
    const previous = knownById.get(String(item.video_id)) || {};
    return {
      ...previous,
      ...item,
      folder_name: folderName,
      first_seen_at: previous.first_seen_at || previous.discovered_at || now,
      last_seen_at: now,
      missing_since: null,
      active: true,
    };
  });
  const absent = (existing.videos || []).filter(item => !seenIds.has(String(item.video_id))).map(item => {
    if (!isComplete) return item;
    return { ...item, active: false, missing_since: item.missing_since || now };
  });
  const expectedCount = declaredCount ?? null;
  const status = isComplete ? 'completed' : 'partial';
  const missingCount = expectedCount === null ? null : Math.max(0, expectedCount - discovered.length);
  const videos = [...visible, ...absent];

  return {
    manifest: {
      ...existing,
      folder_name: folderName,
      source_page: options.sourcePage,
      collected_at: now,
      last_synced_at: now,
      last_sync_visible_count: discovered.length,
      expected_count: expectedCount,
      collected_count: videos.length,
      active_count: videos.filter(item => item.active !== false).length,
      sync_status: status,
      missing_count: missingCount,
      videos,
    },
    summary: {
      folder: folderName,
      status,
      declared_count: expectedCount,
      discovered_count: discovered.length,
      added_count: newlyAdded.length,
      added_ids: newlyAdded.map(item => String(item.video_id)),
      missing_count: missingCount,
      active_count: videos.filter(item => item.active !== false).length,
      removed_count: isComplete ? absent.filter(item => item.active === false).length : 0,
    },
  };
}
