const {
  S3Client,
  GetObjectCommand,
  CopyObjectCommand,
} = require("@aws-sdk/client-s3");
const { Upload } = require("@aws-sdk/lib-storage");
const { spawn } = require("child_process");
const fs = require("fs");
const keys = require("./keys");

const REGION = "us-east-2";
const DATABASES = ["citymarket", "weer", "pagser", "rustle", "harbourfront"];
const BUCKET = "db-vault-5421";
const INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

const s3Client = new S3Client({ region: REGION });

// ── Helper Functions ─────────────────────────────────────────────────────────

const log = (status, msg) => {
  console.log(`[${status}] [${new Date().toLocaleString()}] ${msg}`);
}

const isDaily = (timestamp) => {
  return /^\d{4}-\d{2}-\d{2}$/.test(timestamp);
};

// For now it just removes the trailing slash if present, but we could add more normalization later if needed.
// So both "dbvault restore all@2024-08-01T12-00-00" and "dbvault restore all@2024-08-01T12-00-00/" would work as expected.
const normalizeTimestamp = (ts) => {
  return ts && ts.replace(/\/$/, "");
};

const resolveTargets = (target) => {
  if (target === "all") return DATABASES;
  if (!DATABASES.includes(target)) {
    console.error(
      `Unknown database "${target}". Known: ${DATABASES.join(", ")}`,
    );
    process.exit(1);
  }
  return [target];
};

// ── Backup ────────────────────────────────────────────────────────────────────

const backupDatabase = (db, timestamp) => {
  return new Promise((resolve, reject) => {
    const dump = spawn(
      "pg_dump",
      [
        "-h",
        keys.DB_HOST,
        "-p",
        keys.DB_PORT,
        "-U",
        keys.DB_USER,
        "--clean",
        "--if-exists",
        "--create",
        db,
      ],
      { env: { ...process.env, PGPASSWORD: keys.DB_PASSWORD } },
    );

    let stderr = "";
    dump.stderr.on("data", (d) => (stderr += d));

    const key = `backups/${timestamp}/${db}-bak.sql`;

    const upload = new Upload({
      client: s3Client,
      params: { Bucket: BUCKET, Key: key, Body: dump.stdout },
      queueSize: 4,
      partSize: 5 * 1024 * 1024,
    });

    let dumpError = null;

    dump.on("error", reject);
    dump.on("close", (code) => {
      if (code !== 0) {
        dumpError = new Error(
          `pg_dump failed (exit ${code}): ${stderr.trim()}`,
        );
        upload.abort().catch(() => { });
      }
    });

    upload
      .done()
      .then(() => {
        if (dumpError) return reject(dumpError);
        resolve(key);
      })
      .catch((err) => {
        if (!dumpError) dump.kill();
        reject(dumpError || err);
      });
  });
};

const backupAll = async (dbs = DATABASES, daily = false) => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (const db of dbs) {
    try {
      const key = await backupDatabase(db, timestamp);
      log("+", `Backed up ${db}@${timestamp}`);
      if (daily) {
        const date = new Date().toISOString().slice(0, 10);
        const destKey = `daily/${date}/${db}-bak.sql`;
        const retainUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        await s3Client.send(
          new CopyObjectCommand({
            Bucket: BUCKET,
            CopySource: `${BUCKET}/${key}`,
            Key: destKey,
            ObjectLockMode: "COMPLIANCE",
            ObjectLockRetainUntilDate: retainUntil,
          }),
        );
        log("+", `Daily backup ${db}@${date}`);
      }
    } catch (err) {
      log("-", `Error backing up ${db}:`);
      console.error(err);
    }
  }
};

// ── Restore ───────────────────────────────────────────────────────────────────

const terminateConnections = (db) => {
  return new Promise((resolve, reject) => {
    const psql = spawn(
      "psql",
      [
        "-h",
        keys.DB_HOST,
        "-p",
        keys.DB_PORT,
        "-U",
        keys.DB_USER,
        "-d",
        "postgres",
        "-c",
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${db}' AND pid <> pg_backend_pid()`,
      ],
      {
        env: { ...process.env, PGPASSWORD: keys.DB_PASSWORD },
        stdio: "inherit",
      },
    );
    psql.on("error", reject);
    psql.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`terminate connections failed (${code})`)),
    );
  });
};

const restoreDatabase = async (db, timestamp) => {
  const prefix = isDaily(timestamp) ? "daily" : "backups";
  const key = `${prefix}/${timestamp}/${db}-bak.sql`;

  await terminateConnections(db);

  const { Body } = await s3Client.send(
    new GetObjectCommand({ Bucket: BUCKET, Key: key }),
  );

  await new Promise((resolve, reject) => {
    const psql = spawn(
      "psql",
      [
        "-h",
        keys.DB_HOST,
        "-p",
        keys.DB_PORT,
        "-U",
        keys.DB_USER,
        "-d",
        "postgres",
      ],
      {
        stdio: ["pipe", "inherit", "inherit"],
        env: { ...process.env, PGPASSWORD: keys.DB_PASSWORD },
      },
    );

    psql.on("error", reject);
    psql.on("close", (code) => {
      if (code !== 0) reject(new Error(`psql exited with code ${code}`));
      else resolve();
    });

    Body.pipe(psql.stdin);
  });

  log("+", `Successfully restored ${db}@${timestamp}`);
};

const restoreAll = async (dbs = DATABASES, timestamp) => {
  for (const db of dbs) {
    try {
      await restoreDatabase(db, timestamp);
    } catch (err) {
      log("-", `Error restoring ${db}.`);
    }
  }
};

// ── CLI / Scheduler ───────────────────────────────────────────────────────────

const command = process.argv[2];
const target = process.argv[3];

(async () => {
  if (!command) {
    setInterval(backupAll, INTERVAL_MS);
    setInterval(() => backupAll(DATABASES, true), DAILY_INTERVAL_MS);
    return;
  }

  if (command === "backup") {
    if (!target) {
      console.error("Usage: dbvault backup <database|all>");
      process.exit(1);
    }
    await backupAll(resolveTargets(target));
    process.exit(0);
  }

  if (command === "restore") {
    const [dbPart, timestamp] = (target || "").split("@");
    if (!dbPart || !timestamp) {
      console.error("Usage: dbvault restore <database|all>@<timestamp>");
      console.error(
        "  Normal backup: dbvault restore weer@2026-05-30T00-11-15-963Z",
      );
      console.error("  Daily backup:  dbvault restore all@2026-05-30");
      process.exit(1);
    }
    await restoreAll(resolveTargets(dbPart), normalizeTimestamp(timestamp));
    process.exit(0);
  }

  console.error(`Unknown command "${command}".`);
  console.error("Usage: dbvault backup <database|all>");
  console.error("       dbvault restore <database|all>@<timestamp>");
  process.exit(1);
})();
