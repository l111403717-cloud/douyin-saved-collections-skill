import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeFolderName, reconcileCollection, validateConfig } from '../scripts/sync-utils.mjs';

const environment = { LOCALAPPDATA: 'C:\\Users\\Example\\AppData\\Local' };

test('rejects unsafe folder names and accepts configured Chinese names', () => {
  assert.equal(assertSafeFolderName(' 实习 '), '实习');
  for (const name of ['../private', 'CON', 'cc插件?', 'trailing.']) {
    assert.throws(() => assertSafeFolderName(name));
  }
});

test('rejects duplicate names, non-Douyin URLs, and ordinary browser profiles', () => {
  const base = {
    source_page: 'https://www.douyin.com/user/self',
    profile_dir: 'C:\\private\\douyin-profile',
    data_dir: 'C:\\private\\douyin-data',
    folders: ['实习', 'cc插件'],
  };
  assert.deepEqual(validateConfig(base, environment).folders, ['实习', 'cc插件']);
  assert.throws(() => validateConfig({ ...base, source_page: 'http://evil.example' }, environment));
  assert.throws(() => validateConfig({ ...base, folders: ['实习', '实习'] }, environment));
  assert.throws(() => validateConfig({ ...base, profile_dir: 'C:\\Users\\Example\\AppData\\Local\\Google\\Chrome\\User Data' }, environment));
});

test('marks mismatched counts partial without removing absent historical videos', () => {
  const result = reconcileCollection({ videos: [{ video_id: 'old', active: true, first_seen_at: '2026-01-01T00:00:00Z' }] }, {
    folderName: 'cc插件',
    sourcePage: 'https://www.douyin.com/user/self',
    declaredCount: 2,
    discovered: [{ video_id: 'new', source_url: 'https://www.douyin.com/video/new' }],
    now: '2026-08-06T00:00:00Z',
  });
  assert.equal(result.summary.status, 'partial');
  assert.equal(result.summary.added_count, 1);
  assert.equal(result.manifest.videos.find(item => item.video_id === 'old').active, true);
  assert.equal(result.manifest.videos.find(item => item.video_id === 'new').first_seen_at, '2026-08-06T00:00:00Z');
});

test('marks an empty fully observed collection complete and records removals', () => {
  const result = reconcileCollection({ videos: [{ video_id: 'old', active: true }] }, {
    folderName: '实习',
    sourcePage: 'https://www.douyin.com/user/self',
    declaredCount: 0,
    discovered: [],
    now: '2026-08-06T00:00:00Z',
  });
  assert.equal(result.summary.status, 'completed');
  assert.equal(result.summary.removed_count, 1);
  assert.equal(result.manifest.videos[0].active, false);
  assert.equal(result.manifest.videos[0].missing_since, '2026-08-06T00:00:00Z');
});
