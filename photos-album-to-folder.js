// --------------------------------------------------
// CONFIG  — values loaded from environment (.env via run.sh)
// --------------------------------------------------
ObjC.import("stdlib");

function env(name) {
  try { return $.getenv(name); } catch (_) { return ""; }
}

const DIR_TMP    = env("DIR_TMP")    || "/tmp/photos-album-to-folder-tmp";
const DIR_DEST   = env("DIR_DEST")   || "";
const ALBUM_NAME = env("ALBUM_NAME") || "";

// --------------------------------------------------
// BOOTSTRAP
// --------------------------------------------------
const app = Application("Photos");
const sys = Application.currentApplication();
sys.includeStandardAdditions = true;

// --------------------------------------------------
// LOGGING
// --------------------------------------------------
function ts() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function log(msg)  { console.log(`[${ts()}]     ${msg}`); }
function info(msg) { console.log(`[${ts()}]  i  ${msg}`); }
function ok(msg)   { console.log(`[${ts()}]  v  ${msg}`); }
function warn(msg) { console.log(`[${ts()}]  !  ${msg}`); }
function fail(msg) { console.log(`[${ts()}]  x  ${msg}`); }
function sep()     { console.log(`[${ts()}]  ${"─".repeat(55)}`); }

// --------------------------------------------------
// SHELL HELPER
// --------------------------------------------------

/**
 * Wraps a POSIX path in single quotes, escaping any internal single quotes.
 * Safe for paths that contain spaces or special characters.
 */
function q(str) {
  return "'" + str.replace(/'/g, "'\\''") + "'";
}

/**
 * Executes a shell command via osascript's StandardAdditions.
 * Throws on non-zero exit (JXA surfaces this automatically as an Error).
 *
 * NOTE — AppleEvent timeouts: doExportRendered() uses AppleScript with a
 * 3600s timeout block so exports won't hit the 2-minute JXA default.
 * Other AppleEvent calls still use the system default timeout.
 */
function shell(cmd) {
  return sys.doShellScript(cmd);
}

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

/**
 * Replaces characters that are unsafe in filenames with underscores.
 * Photos IDs may contain slashes, colons, etc.
 * E.g. "BB7F1CDD-77B1/L0/001" → "BB7F1CDD-77B1_L0_001"
 */
function sanitizeId(id) {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * Returns true if DIR_TMP contains no files (excluding .DS_Store).
 */
function isTmpEmpty() {
  shell(`rm -f ${q(DIR_TMP)}/.DS_Store`);
  const result = shell(
    `find ${q(DIR_TMP)} -mindepth 1 ! -name '.DS_Store' -print -quit`
  );
  return result === "";
}

/**
 * Removes all files from DIR_TMP (excluding .DS_Store).
 * Used to clean up after a successful export or after a failed one.
 */
function cleanTmpFolder() {
  shell(
    `find ${q(DIR_TMP)} -maxdepth 1 -type f ! -name '.DS_Store' -delete 2>/dev/null || true`
  );
}

/**
 * Returns true if a file named <safeId>.* already exists in DIR_DEST.
 * The check is extension-agnostic so it works even if HEIC becomes JPEG.
 */
function alreadyExported(safeId) {
  const result = shell(
    `find ${q(DIR_DEST)} -maxdepth 1 -type f -name ${q(safeId + ".*")} -print -quit 2>/dev/null || true`
  );
  return result !== "";
}

/**
 * Returns the basename of the first file found in DIR_TMP, or "" if empty.
 * Used to discover the filename Photos chose when exporting.
 */
function getTmpFilename() {
  const result = shell(
    `find ${q(DIR_TMP)} -maxdepth 1 -type f ! -name '.DS_Store' -print -quit`
  );
  return result !== "" ? shell(`basename ${q(result)}`) : "";
}

/**
 * Exports one photo as a rendered (non-original) file to DIR_TMP via
 * AppleScript with a 1-hour timeout. Passes the photo id as an argv
 * argument so AppleScript can look it up by id.
 */
function doExportRendered(photo) {
  const photoId = photo.id();
  const script = [
    "on run argv",
    "  set photoId to item 1 of argv",
    "  with timeout of 3600 seconds",
    '    tell application "Photos"',
    "      try",
    "        set p to first media item whose id is photoId",
    `        export {p} to ("${DIR_TMP}" as POSIX file) without using originals`,
    "      on error errMsg",
    '        error "doExportRendered: " & errMsg',
    "      end try",
    "    end tell",
    "  end timeout",
    "end run",
  ].join("\n");
  shell(`osascript -l AppleScript -e ${q(script)} ${q(photoId)}`);
}

// --------------------------------------------------
// MAIN
// --------------------------------------------------

sep();
info(`Photos-album-to-folder sync starting`);
info(`Album  : ${ALBUM_NAME}`);
info(`Dest   : ${DIR_DEST}`);
sep();

if (!ALBUM_NAME) {
  fail("ALBUM_NAME is not set. Check your .env file.");
} else if (!DIR_DEST) {
  fail("DIR_DEST is not set. Check your .env file.");
} else {
  // Ensure staging and destination folders exist
  shell(`mkdir -p ${q(DIR_TMP)} ${q(DIR_DEST)}`);

  // Warn and clean if a previous crashed run left files in TMP
  if (!isTmpEmpty()) {
    warn("Temp folder is not empty (leftover from a previous run) — cleaning…");
    cleanTmpFolder();
  }

  // Support "FolderName/AlbumName" syntax for albums nested inside a folder.
  let theAlbum = null;
  if (ALBUM_NAME.includes("/")) {
    const slashIdx   = ALBUM_NAME.indexOf("/");
    const folderName = ALBUM_NAME.slice(0, slashIdx);
    const albumName  = ALBUM_NAME.slice(slashIdx + 1);
    const folders    = app.folders.whose({ name: folderName });
    if (folders && folders.length > 0) {
      const nested = folders[0].albums.whose({ name: albumName });
      if (nested && nested.length > 0) theAlbum = nested[0];
    }
  } else {
    const albums = app.albums.whose({ name: ALBUM_NAME });
    if (albums && albums.length > 0) theAlbum = albums[0];
  }

  if (!theAlbum) {
    fail(`Album not found: "${ALBUM_NAME}"`);
  } else {
    const total    = theAlbum.mediaItems().length;
    info(`Found ${total} item(s) in album "${ALBUM_NAME}"`);
    sep();

    let exported = 0;
    let skipped  = 0;
    let failed   = 0;

    // Collect every safeId present in the album so we can detect
    // files in DIR_DEST that no longer have a matching album entry.
    const albumSafeIds = new Set();

    // No cursor trick needed: we never mutate the album (no keywords added),
    // so indices stay stable throughout the loop.
    for (let i = 0; i < total; i++) {
      const photo    = theAlbum.mediaItems.at(i);
      const filename = photo.filename();
      const safeId   = sanitizeId(photo.id());
      const prefix   = `[${i + 1}/${total}] ${filename}`;

      albumSafeIds.add(safeId);

      log(prefix);

      try {
        // Skip if a file with this photo's id already exists in DEST
        if (alreadyExported(safeId)) {
          info(`${prefix}  →  already in destination, skipping`);
          skipped++;
          sep();
          continue;
        }

        // Export rendered version to staging TMP folder
        info(`${prefix}  →  exporting from Photos…`);
        doExportRendered(photo);

        // Discover what filename Photos chose in TMP
        const tmpFilename = getTmpFilename();
        if (tmpFilename === "") {
          throw new Error("No file found in temp folder after export");
        }

        // Extract extension from the exported file
        const dotIdx = tmpFilename.lastIndexOf(".");
        const ext    = dotIdx !== -1 ? tmpFilename.slice(dotIdx) : "";

        // Move to destination with stable id-based name
        const destFilename = `${safeId}${ext}`;
        shell(`mv ${q(`${DIR_TMP}/${tmpFilename}`)} ${q(`${DIR_DEST}/${destFilename}`)}`);

        ok(`${prefix}  →  exported as ${destFilename}`);
        exported++;

      } catch (e) {
        // Per-photo errors: log, clean TMP, continue — never halt the sync
        fail(`${prefix}  →  error: ${e.message}`);
        failed++;
        try { cleanTmpFolder(); } catch (_) {}
      }

      sep();
    }

    // Detect files in DIR_DEST that have no matching photo in the album
    sep();
    info(`Checking for orphaned files in destination…`);
    const destFiles = shell(
      `find ${q(DIR_DEST)} -maxdepth 1 -type f ! -name '.DS_Store' -print 2>/dev/null || true`
    );
    let orphaned = 0;
    if (destFiles !== "") {
      for (const filePath of destFiles.split("\n")) {
        if (filePath === "") continue;
        const base    = shell(`basename ${q(filePath)}`);
        const dotIdx  = base.lastIndexOf(".");
        const stem    = dotIdx !== -1 ? base.slice(0, dotIdx) : base;
        if (!albumSafeIds.has(stem)) {
          warn(`Orphaned file (not in album): ${base}`);
          orphaned++;
        }
      }
    }
    if (orphaned === 0) {
      info(`No orphaned files found.`);
    }

    // Summary
    sep();
    info(`Sync finished.`);
    info(`  Exported : ${exported}`);
    info(`  Skipped  : ${skipped}`);
    info(`  Failed   : ${failed}`);
    info(`  Orphaned : ${orphaned}`);
    sep();
  }
}
