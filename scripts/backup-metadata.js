const fs = require("node:fs");

const [out, files, bytes] = process.argv.slice(2);
if (!out || files === undefined || bytes === undefined) {
  console.error("usage: backup-metadata.js <output> <mediaFiles> <mediaBytes>");
  process.exit(1);
}

const url = new URL(process.env.DATABASE_URL);
const database = url.pathname.replace(/^\//, "");

fs.writeFileSync(
  out,
  JSON.stringify(
    {
      format: "rhema-farm-os-backup",
      version: 1,
      createdAt: new Date().toISOString(),
      database: { host: url.hostname, port: url.port || "5432", name: database },
      media: { files: Number(files), bytes: Number(bytes) },
      components: ["database.dump", "media.tar.gz"]
    },
    null,
    2
  ) + "\n",
  { mode: 0o600 }
);
