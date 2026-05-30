const { S3Client, ListObjectsV2Command, GetObjectCommand, CopyObjectCommand } = require("@aws-sdk/client-s3");
const { Upload } = require("@aws-sdk/lib-storage");
const { spawn } = require("child_process");
const fs = require("fs");
const keys = require("./keys");

const REGION = "us-east-2";
const DATABASES = ["citymarket", "weer", "pagser", "rustle", "harbourfront"];
const BUCKET = "db-vault-5421";
const INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

const s3Client = new S3Client({ region: REGION });
const DAILY_STATE_FILE = "./last-daily-backup";

// ── Daily snapshot helpers ────────────────────────────────────────────────────

const getTodayDate = () => new Date().toISOString().slice(0, 10);

const needsDailyBackup = () => {
  try { return fs.readFileSync(DAILY_STATE_FILE, "utf8").trim() !== getTodayDate(); }
  catch { return true; }
};

const markDailyBackupDone = () => fs.writeFileSync(DAILY_STATE_FILE, getTodayDate());

const copyToDaily = async (sourceKey, db) => {
  const destKey = `daily/${getTodayDate()}/${db}-bak.sql`;
  await s3Client.send(new CopyObjectCommand({
    Bucket: BUCKET,
    CopySource: `${BUCKET}/${sourceKey}`,
    Key: destKey,
  }));
  console.log(`-> ${db} → s3://${BUCKET}/${destKey} (daily)`);
};

// ── Backup ────────────────────────────────────────────────────────────────────

const backupDatabase = (db, timestamp) =>
  new Promise((resolve, reject) => {
    console.log(`Backing up ${db}...`);

    const dump = spawn("pg_dump", [
      "-h", keys.DB_HOST,
      "-p", keys.DB_PORT,
      "-U", keys.DB_USER,
      "--clean", "--if-exists", "--create", db,
    ], { env: { ...process.env, PGPASSWORD: keys.DB_PASSWORD } });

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
        dumpError = new Error(`pg_dump failed (exit ${code}): ${stderr.trim()}`);
        upload.abort().catch(() => { });
      }
    });

    upload
      .done()
      .then(() => {
        if (dumpError) return reject(dumpError);
        console.log(`-> ${db} → s3://${BUCKET}/${key}`);
        resolve(key);
      })
      .catch((err) => {
        if (!dumpError) dump.kill();
        reject(dumpError || err);
      });
  });

let pendingDailyBackup = needsDailyBackup();

const scheduleMidnightReset = () => {
  const now = new Date();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  setTimeout(() => {
    pendingDailyBackup = true;
    scheduleMidnightReset();
  }, midnight - now);
};

const backupAll = async (dbs = DATABASES) => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  console.log(`\n[${new Date().toLocaleString()}] Backing up: ${dbs.join(", ")}${pendingDailyBackup ? " (+ daily snapshot)" : ""}`);
  for (const db of dbs) {
    try {
      const key = await backupDatabase(db, timestamp);
      if (pendingDailyBackup) await copyToDaily(key, db);
    } catch (err) {
      console.error(`-> ${db}: ${err.message}`);
    }
  }
  if (pendingDailyBackup) { markDailyBackupDone(); pendingDailyBackup = false; }
  console.log(`Done.`);
};

// ── Restore ───────────────────────────────────────────────────────────────────

const getLatestKey = async (db) => {
  const keys = [];
  let token;
  do {
    const res = await s3Client.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: "backups/", ContinuationToken: token })
    );
    (res.Contents || []).forEach((o) => keys.push(o.Key));
    token = res.NextContinuationToken;
  } while (token);

  const matching = keys.filter((k) => k.endsWith(`/${db}-bak.sql`)).sort().reverse();
  if (matching.length === 0) throw new Error(`No backup found for "${db}" in s3://${BUCKET}`);
  return matching[0];
};

const terminateConnections = (db) =>
  new Promise((resolve, reject) => {
    const psql = spawn("psql", [
      "-h", keys.DB_HOST, "-p", keys.DB_PORT, "-U", keys.DB_USER, "-d", "postgres",
      "-c", `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${db}' AND pid <> pg_backend_pid()`,
    ], { env: { ...process.env, PGPASSWORD: keys.DB_PASSWORD }, stdio: "inherit" });
    psql.on("error", reject);
    psql.on("close", (code) => code === 0 ? resolve() : reject(new Error(`terminate connections failed (${code})`)));
  });

const restoreDatabase = async (db, timestamp) => {
  const key = timestamp ? `backups/${timestamp}/${db}-bak.sql` : await getLatestKey(db);
  console.log(`  Restoring ${db} from s3://${BUCKET}/${key}...`);

  await terminateConnections(db);

  const { Body } = await s3Client.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));

  await new Promise((resolve, reject) => {
    // Connect to the system "postgres" DB — the dump's DROP/CREATE DATABASE handles the rest
    const psql = spawn("psql", ["-h", keys.DB_HOST, "-p", keys.DB_PORT, "-U", keys.DB_USER, "-d", "postgres"], {
      stdio: ["pipe", "inherit", "inherit"],
      env: { ...process.env, PGPASSWORD: keys.DB_PASSWORD },
    });

    psql.on("error", reject);
    psql.on("close", (code) => {
      if (code !== 0) reject(new Error(`psql exited with code ${code}`));
      else resolve();
    });

    Body.pipe(psql.stdin);
  });

  console.log(`-> ${db} restored`);
};

const restoreAll = async (dbs = DATABASES, timestamp) => {
  console.log(`\nRestoring: ${dbs.join(", ")}${timestamp ? ` @ ${timestamp}` : ""}`);
  for (const db of dbs) {
    try {
      await restoreDatabase(db, timestamp);
    } catch (err) {
      console.error(`-> ${db}: ${err.message}`);
    }
  }
  console.log(`Done.`);
};

// For now it just removes the trailing slash if present, but we could add more normalization later if needed.
// So both "dbvault restore all@2024-08-01T12-00-00" and "dbvault restore all@2024-08-01T12-00-00/" would work as expected.
const normalizeTimestamp = (ts) => ts && ts.replace(/\/$/, "");

// ── CLI / Scheduler ───────────────────────────────────────────────────────────

const [, , command, target] = process.argv;

const resolveTargets = (target) => {
  if (target === "all") return DATABASES;
  if (!DATABASES.includes(target)) {
    console.error(`Unknown database "${target}". Known: ${DATABASES.join(", ")}`);
    process.exit(1);
  }
  return [target];
};

(async () => {
  if (!command) {
    scheduleMidnightReset();
    await backupAll();
    setInterval(backupAll, INTERVAL_MS);
    return;
  }

  if (command === "backup") {
    if (!target) { console.error("Usage: dbvault backup <database|all>"); process.exit(1); }
    await backupAll(resolveTargets(target));
    process.exit(0);
  }

  if (command === "restore") {
    if (!target) { console.error("Usage: dbvault restore <database|all>[@timestamp]"); process.exit(1); }
    const [dbPart, timestamp] = target.split("@");
    await restoreAll(resolveTargets(dbPart), normalizeTimestamp(timestamp));
    process.exit(0);
  }

  console.error(`Unknown command "${command}".`);
  console.error("Usage: dbvault [backup|restore] [<database>|all][@timestamp]");
  process.exit(1);
})();
