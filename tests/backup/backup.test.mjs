import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const root = process.cwd();
const ADMIN_URL =
  process.env.BACKUP_TEST_ADMIN_URL ||
  "postgresql://rhema:rhema_dev_password@127.0.0.1:5432/postgres";
const SOURCE_DB = "rhema_backup_test";
const TARGET_DB = "rhema_restore_test";
const SOURCE_URL = ADMIN_URL.replace(/\/[^/?]+(\?.*)?$/, `/${SOURCE_DB}?schema=public`);
const TARGET_URL = ADMIN_URL.replace(/\/[^/?]+(\?.*)?$/, `/${TARGET_DB}?schema=public`);

const workspace = mkdtempSync(path.join(tmpdir(), "rhema-backup-test-"));
const mediaSource = path.join(workspace, "media-source");
const mediaRestored = path.join(workspace, "media-restored");
const backupDir = path.join(workspace, "backups");
let backupSet;

function psql(url, sql) {
  return execFileSync("psql", [url.split("?")[0], "-v", "ON_ERROR_STOP=1", "-tAc", sql], { encoding: "utf8" }).trim();
}

function recreateDatabase(name) {
  psql(ADMIN_URL, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  psql(ADMIN_URL, `CREATE DATABASE "${name}"`);
}

function migrate(url) {
  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe"
  });
}

function resetMedia() {
  fs.rmSync(mediaRestored, { recursive: true, force: true });
  fs.mkdirSync(mediaRestored, { recursive: true });
  fs.writeFileSync(path.join(mediaRestored, "original.bin"), Buffer.from("original-media"));
}

function resetTarget() {
  recreateDatabase(TARGET_DB);
  migrate(TARGET_URL);
  psql(
    TARGET_URL,
    `INSERT INTO "Organisation" (id, name) VALUES ('keep-org', 'Keep Org');
     INSERT INTO "Customer" (id, name, "orgId", "createdAt") VALUES ('keep-me', 'Keep me', 'keep-org', now());`
  );
  resetMedia();
}

function replaceMediaArchive(setDir, kind, escapeName) {
  const script = String.raw`
import io, sys, tarfile
path, kind, escape = sys.argv[1], sys.argv[2], sys.argv[3]
data = b"malicious-payload"
with tarfile.open(path, "w:gz") as archive:
    if kind == "absolute":
        info = tarfile.TarInfo("/tmp/" + escape)
        info.size = len(data)
        archive.addfile(info, io.BytesIO(data))
    elif kind == "traversal":
        info = tarfile.TarInfo("../" + escape)
        info.size = len(data)
        archive.addfile(info, io.BytesIO(data))
    elif kind == "symlink":
        info = tarfile.TarInfo("./link")
        info.type = tarfile.SYMTYPE
        info.linkname = "/etc/passwd"
        archive.addfile(info)
`;
  execFileSync("python3", ["-c", script, path.join(setDir, "media.tar.gz"), kind, escapeName]);
  const metadataPath = path.join(setDir, "metadata.json");
  const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
  metadata.media.files = kind === "symlink" ? 0 : 1;
  metadata.media.bytes = kind === "symlink" ? 0 : Buffer.byteLength("malicious-payload");
  fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + "\n");
  execFileSync("bash", ["-c", `cd "${setDir}" && sha256sum database.dump media.tar.gz metadata.json > checksums.sha256`]);
}

function runRestore(setDir, { confirm = TARGET_DB, allowNonProd = true } = {}) {
  return spawnSync("bash", ["scripts/restore.sh"], {
    cwd: root,
    env: {
      ...process.env,
      DATABASE_URL: TARGET_URL,
      BACKUP_SET: setDir,
      MEDIA_ROOT: mediaRestored,
      RESTORE_CONFIRM: confirm,
      RESTORE_ALLOW_NON_PROD: allowNonProd ? "1" : ""
    },
    encoding: "utf8"
  });
}

function copySet() {
  const destination = path.join(workspace, `copy-${randomBytes(4).toString("hex")}`);
  fs.cpSync(backupSet, destination, { recursive: true });
  return destination;
}

function hashes(directory) {
  const result = {};
  for (const entry of fs.readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (fs.statSync(full).isFile()) {
      result[entry] = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    }
  }
  return result;
}

function expectRejected(result, label) {
  assert.notEqual(result.status, 0, `${label} should fail`);
  assert.equal(
    psql(TARGET_URL, `SELECT count(*) FROM "Customer" WHERE id = 'keep-me'`),
    "1",
    `${label} must not modify the target`
  );
  assert.equal(psql(TARGET_URL, 'SELECT count(*) FROM "Media"'), "0", `${label} must not restore rows`);
}

before(async () => {
  fs.mkdirSync(mediaSource, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  recreateDatabase(SOURCE_DB);
  migrate(SOURCE_URL);

  const client = new PrismaClient({ datasources: { db: { url: SOURCE_URL } } });
  const org = await client.organisation.create({ data: { name: "Backup Test Farm", currency: "NGN" } });
  const user = await client.user.create({
    data: {
      orgId: org.id,
      name: "Backup User",
      email: "backup@test.local",
      passwordHash: "not-used",
      role: "ADMIN"
    }
  });
  const keys = [];
  for (let index = 0; index < 2; index += 1) {
    const key = `media-${index}-${randomBytes(4).toString("hex")}.png`;
    fs.writeFileSync(path.join(mediaSource, key), randomBytes(4096));
    await client.media.create({
      data: {
        orgId: org.id,
        filename: `evidence-${index}.png`,
        mimeType: "image/png",
        size: 4096,
        storageKey: key,
        kind: "PHOTO",
        uploadedById: user.id
      }
    });
    keys.push(key);
  }
  await client.$disconnect();

  execFileSync("bash", ["scripts/backup.sh"], {
    cwd: root,
    env: {
      ...process.env,
      DATABASE_URL: SOURCE_URL,
      MEDIA_ROOT: mediaSource,
      BACKUP_DIR: backupDir
    },
    stdio: "pipe"
  });
  backupSet = fs.readdirSync(backupDir).map((entry) => path.join(backupDir, entry))[0];
});

after(() => {
  try {
    psql(ADMIN_URL, `DROP DATABASE IF EXISTS "${SOURCE_DB}" WITH (FORCE)`);
    psql(ADMIN_URL, `DROP DATABASE IF EXISTS "${TARGET_DB}" WITH (FORCE)`);
  } catch {
    /* best effort */
  }
  rmSync(workspace, { recursive: true, force: true });
});

test("backup set contains database, media, metadata and checksums", () => {
  for (const component of ["database.dump", "media.tar.gz", "metadata.json", "checksums.sha256"]) {
    assert.ok(fs.existsSync(path.join(backupSet, component)), `${component} should exist`);
  }
  const metadata = JSON.parse(fs.readFileSync(path.join(backupSet, "metadata.json"), "utf8"));
  assert.equal(metadata.format, "rhema-farm-os-backup");
  assert.equal(metadata.version, 1);
  assert.equal(metadata.media.files, 2);
  const sourceBytes = fs
    .readdirSync(mediaSource)
    .reduce((sum, entry) => sum + fs.statSync(path.join(mediaSource, entry)).size, 0);
  assert.equal(metadata.media.bytes, sourceBytes);
  assert.equal(metadata.database.name, SOURCE_DB);
  assert.ok(!JSON.stringify(metadata).includes("rhema_dev_password"), "metadata must not contain credentials");
});

test("restore brings back matching database rows and media bytes", () => {
  resetTarget();
  const result = runRestore(backupSet);
  assert.equal(result.status, 0, result.stderr || result.stdout);

  assert.equal(psql(TARGET_URL, 'SELECT count(*) FROM "Media"'), "2");
  assert.equal(
    psql(TARGET_URL, 'SELECT count(*) FROM "Media" m JOIN "User" u ON u.id = m."uploadedById"'),
    "2"
  );
  assert.equal(
    psql(TARGET_URL, `SELECT count(*) FROM "Customer" WHERE id = 'keep-me'`),
    "0",
    "the restore replaces the target schema"
  );

  assert.deepEqual(hashes(mediaRestored), hashes(mediaSource), "media bytes must match the source");
});

test("restore rejects a missing media archive before touching the database", () => {
  resetTarget();
  const copy = copySet();
  fs.rmSync(path.join(copy, "media.tar.gz"));
  expectRejected(runRestore(copy), "missing media archive");
});

test("restore rejects an invalid media checksum before touching the database", () => {
  resetTarget();
  const copy = copySet();
  fs.appendFileSync(path.join(copy, "media.tar.gz"), Buffer.from("tampered"));
  expectRejected(runRestore(copy), "invalid media checksum");
});

test("restore rejects a missing database dump", () => {
  resetTarget();
  const copy = copySet();
  fs.rmSync(path.join(copy, "database.dump"));
  expectRejected(runRestore(copy), "missing database dump");
});

test("restore rejects a corrupt database dump even when its checksum matches", () => {
  resetTarget();
  const copy = copySet();
  fs.writeFileSync(path.join(copy, "database.dump"), "this is not a pg_dump archive");
  execFileSync("bash", ["-c", `cd "${copy}" && sha256sum database.dump media.tar.gz metadata.json > checksums.sha256`]);
  expectRejected(runRestore(copy), "corrupt database dump");
});

test("restore rejects a missing checksum file", () => {
  resetTarget();
  const copy = copySet();
  fs.rmSync(path.join(copy, "checksums.sha256"));
  expectRejected(runRestore(copy), "missing checksum file");
});

test("restore rejects an incorrect target confirmation", () => {
  resetTarget();
  expectRejected(runRestore(backupSet, { confirm: "some_other_database" }), "wrong target confirmation");
});

test("restore refuses an automated restore without the non-production flag", () => {
  resetTarget();
  expectRejected(runRestore(backupSet, { allowNonProd: false }), "missing non-production flag");
});

test("restore rejects an absolute-path archive entry", () => {
  resetTarget();
  const copy = copySet();
  const escapeName = `rhema-escape-${randomBytes(4).toString("hex")}.txt`;
  replaceMediaArchive(copy, "absolute", escapeName);
  const result = runRestore(copy);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsafe archive/);
  assert.equal(psql(TARGET_URL, `SELECT count(*) FROM "Customer" WHERE id = 'keep-me'`), "1");
  assert.equal(psql(TARGET_URL, 'SELECT count(*) FROM "Media"'), "0");
  assert.ok(!fs.existsSync(path.join("/tmp", escapeName)), "nothing may be written outside the staging directory");
});

test("restore rejects a parent-directory traversal entry", () => {
  resetTarget();
  const copy = copySet();
  const escapeName = `rhema-escape-${randomBytes(4).toString("hex")}.txt`;
  replaceMediaArchive(copy, "traversal", escapeName);
  const result = runRestore(copy);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsafe archive/);
  assert.equal(psql(TARGET_URL, `SELECT count(*) FROM "Customer" WHERE id = 'keep-me'`), "1");
  assert.equal(psql(TARGET_URL, 'SELECT count(*) FROM "Media"'), "0");
  assert.ok(!fs.existsSync(path.join(workspace, escapeName)), "nothing may escape the staging directory");
});

test("restore rejects a symlink archive entry", () => {
  resetTarget();
  const copy = copySet();
  replaceMediaArchive(copy, "symlink", "unused");
  const result = runRestore(copy);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsafe archive/);
  assert.equal(psql(TARGET_URL, `SELECT count(*) FROM "Customer" WHERE id = 'keep-me'`), "1");
  assert.equal(psql(TARGET_URL, 'SELECT count(*) FROM "Media"'), "0");
  assert.ok(!fs.existsSync(path.join(mediaRestored, "link")), "no symlink may be created");
});

test("restore rejects a media byte-count mismatch", () => {
  resetTarget();
  const copy = copySet();
  const metadataPath = path.join(copy, "metadata.json");
  const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
  metadata.media.bytes += 1;
  fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + "\n");
  execFileSync("bash", ["-c", `cd "${copy}" && sha256sum database.dump media.tar.gz metadata.json > checksums.sha256`]);

  const result = runRestore(copy);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /bytes/);
  assert.equal(psql(TARGET_URL, `SELECT count(*) FROM "Customer" WHERE id = 'keep-me'`), "1");
  assert.equal(psql(TARGET_URL, 'SELECT count(*) FROM "Media"'), "0");
});

test("a failed media swap rolls the database back and keeps the old media", (t) => {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    t.skip("permission-based failure injection needs a non-root user");
    return;
  }
  resetTarget();
  const parent = path.dirname(mediaRestored);
  const original = fs.readFileSync(path.join(mediaRestored, "original.bin"));
  fs.chmodSync(parent, 0o500);
  let result;
  try {
    result = runRestore(backupSet);
  } finally {
    fs.chmodSync(parent, 0o700);
  }

  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /Media directory could not be moved aside|rolled back/);
  assert.equal(
    psql(TARGET_URL, `SELECT count(*) FROM "Customer" WHERE id = 'keep-me'`),
    "1",
    "the database must be rolled back to its pre-restore state"
  );
  assert.equal(psql(TARGET_URL, 'SELECT count(*) FROM "Media"'), "0");
  assert.deepEqual(
    fs.readFileSync(path.join(mediaRestored, "original.bin")),
    original,
    "the original media must survive a failed swap"
  );
});
