# Photos-Album-to-Folder Sync

Continuously syncs a Photos.app album to a local folder by exporting the rendered (non-original) version of each photo. Photos already present in the destination are skipped. The script runs as a daemon, repeating the sync every 15 minutes (configurable).

---

## How it works

```
Every SYNC_INTERVAL seconds (default: 900 = 15 min):

  1. Acquire a lock file — if a previous cycle is still running, skip.
  2. Fetch all media items from the configured Photos album.
  3. For each photo:
       a. Compute a stable, filesystem-safe filename from the photo's unique ID.
       b. Check if <safeId>.* already exists in the destination folder.
          → If YES: skip (already exported).
          → If NO:  export the rendered (non-original) version to a staging
                    temp folder, then move it to the destination.
       c. On any error: log the error and continue to the next photo.
          Errors never halt the sync.
  4. Log a summary: exported / skipped / failed counts.
  5. Release the lock.
  6. Wait SYNC_INTERVAL seconds, then repeat.
```

### One-way sync

This is a **one-way, additive sync**: photos added to the album are exported to the destination folder. Photos removed from the album are **not** deleted from the destination folder. This is intentional — files already on disk are preserved.

---

## File naming

Each exported file is named `<sanitizedPhotoId><ext>`.

- The photo's unique ID (e.g. `BB7F1CDD-77B1-4E05-9ACE-A5FE6BFB56FE/L0/001`) is sanitized by replacing any character that is not alphanumeric, hyphen, or underscore with `_`, yielding a stable, unique filename like `BB7F1CDD-77B1-4E05-9ACE-A5FE6BFB56FE_L0_001.jpeg`.
- The extension comes from whatever Photos produces after rendering (e.g. HEIC → `.jpeg`).
- Because the name is derived from the photo's ID, not its original filename:
  - **No filename collisions** even if multiple photos share the same original filename.
  - **Stable mapping**: the same photo always exports to the same filename.
  - **Easy existence check**: a single `find` command can detect the file regardless of extension.

---

## Setup

### 1. Prerequisites

- macOS (requires `osascript`)
- Photos.app with the target album
- The album name must match exactly (case-sensitive)

### 2. Configure

```bash
cd photos-album-to-folder
cp .env.template .env
```

Edit `.env` and set at minimum:

| Variable       | Description                                         |
|----------------|-----------------------------------------------------|
| `ALBUM_NAME`   | Exact name of the Photos album to sync              |
| `DIR_DEST`     | Destination folder path (created if missing)        |
| `DIR_TMP`      | Temp staging folder (created if missing)            |
| `SYNC_INTERVAL`| Seconds between sync cycles (default: `900`)        |

### 3. Make executable

```bash
chmod +x run.sh
```

---

## Usage

```bash
# Daemon mode — syncs every SYNC_INTERVAL seconds until interrupted
./run.sh

# Single sync and exit (useful for testing or cron)
./run.sh --once

# Disable log file output (logs to terminal only)
./run.sh --no-log

# Override sync interval (e.g. every 5 minutes)
./run.sh --interval 300
```

Press `Ctrl+C` to stop the daemon.

---

## Running as a launchd daemon (auto-start on login)

Create a launchd plist to run the daemon automatically at login.

### 1. Create the plist

Save the following to `~/Library/LaunchAgents/com.trmfreitas.photos-album-to-folder.plist`, replacing the paths as needed:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.trmfreitas.photos-album-to-folder</string>

  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>/path/to/photos-album-to-folder/run.sh</string>
  </array>

  <!-- Keep the daemon alive if it exits -->
  <key>KeepAlive</key>
  <true/>

  <!-- Start at login -->
  <key>RunAtLoad</key>
  <true/>

  <!-- Redirect stdout/stderr to log files -->
  <key>StandardOutPath</key>
  <string>/path/to/photos-album-to-folder/logs/launchd.log</string>
  <key>StandardErrorPath</key>
  <string>/path/to/photos-album-to-folder/logs/launchd-error.log</string>
</dict>
</plist>
```

### 2. Load it

```bash
launchctl load ~/Library/LaunchAgents/com.trmfreitas.photos-album-to-folder.plist
```

### 3. Manage it

```bash
# Start
launchctl start com.trmfreitas.photos-album-to-folder

# Stop
launchctl stop com.trmfreitas.photos-album-to-folder

# Unload (disable auto-start)
launchctl unload ~/Library/LaunchAgents/com.trmfreitas.photos-album-to-folder.plist

# Check status
launchctl list | grep photos-album-to-folder
```

> **Note:** Since the script sends Apple Events to Photos.app, macOS may prompt for permission the first time it runs. Grant access in **System Settings → Privacy & Security → Automation**.

---

## Logs

- Log files are written to `logs/sync_YYYYMMDD_HHMMSS.log` (one file per daemon session).
- The log file uses **plain text** with no ANSI color codes, making it easy to `grep`.
- Terminal output is colorized by log level:

| Marker | Color  | Meaning         |
|--------|--------|-----------------|
| `  i  `| Cyan   | Info            |
| `  v  `| Green  | Success         |
| `  !  `| Yellow | Warning         |
| `  x  `| Red    | Error           |

---

## Troubleshooting

### "Album not found"
- Ensure `ALBUM_NAME` in `.env` matches the album name in Photos exactly, including case.

### "Temp folder is not empty (leftover from a previous run)"
- The script automatically cleans the temp folder at the start of each cycle. This warning is informational.

### AppleEvent timeout during export
- The export is performed via AppleScript with a 1-hour timeout (`with timeout of 3600 seconds`). If an export takes longer than 1 hour, the photo will be logged as failed and the sync will continue with the next photo.

### "Sync already running (PID ...)"
- A previous sync cycle is still in progress. The current cycle is skipped. This is normal for large albums where export takes longer than `SYNC_INTERVAL`.

### Photos prompts for permission
- Go to **System Settings → Privacy & Security → Automation** and allow Terminal (or your launcher) to control Photos.

---

## File structure

```
photos-album-to-folder/
├── photos-album-to-folder.js    — JXA sync script (run by osascript)
├── run.sh                — bash daemon launcher
├── .env.template         — configuration template
├── .env                  — your local config (not committed)
├── README.md             — this file
└── logs/                 — log files (created at runtime)
```
