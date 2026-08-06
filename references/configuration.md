# Configuration

Create a config outside the repository. `setup.ps1` makes one from `config.example.json`.

| Key | Purpose |
| --- | --- |
| `profile_dir` | Dedicated persistent Chrome profile. It contains login cookies and must remain private. |
| `data_dir` | Location for manifests, runtime state, and lock files. It must remain private. |
| `folders` | Exact names of Douyin saved folders to synchronize. |
| `headless` | Set `false` only while debugging. Normal scheduled runs use `true`. |
| `pipeline_command` | Optional local post-sync command. It only runs after newly added IDs are written to the state file. |

`source_page` must be an HTTPS `douyin.com` URL. Folder names must be unique and valid Windows directory names. `profile_dir` must not be the ordinary Chrome or Edge `User Data` directory; create a dedicated profile instead.

## Optional Pipeline Command

Use this only for a pipeline you own and have already tested manually. The command runs once after a non-empty sync. It receives these environment variables:

- `DOUYIN_SYNC_STATE_PATH`: the state JSON path
- `DOUYIN_SYNC_DATA_DIR`: the private data directory
- `DOUYIN_SYNC_TOTAL_NEW`: number of newly discovered items

Keep report destinations and access tokens inside that private pipeline's configuration, not in this skill's repository.

## Data Layout

```text
<data_dir>/
  collections/<folder>/videos.json
  runtime/saved-collections-sync.json
  runtime/saved-collections-sync.lock
```

Each entry records `first_seen_at`, `last_seen_at`, `missing_since`, and `active`. Only a complete folder snapshot marks unseen historical entries inactive. The sync script writes state atomically after each folder and on success or failure. A lock blocks only while its recorded process remains alive; a dead process's lock is removed automatically.
