# Overview

Streams PostgreSQL backups directly to S3 every 15 minutes. Keeps a daily snapshot per DB. Supports full restore from any timestamp.

## Usage

```bash
# Daemon. Backs up every 15 minutes (run via PM2)
dbvault

# Manual backup
dbvault backup all
dbvault backup citymarket

# Restore
dbvault restore all@2026-05-30T00-11-15-963Z
dbvault restore citymarket@2026-05-30T00-11-15-963Z

# Restore from daily snapshot
dbvault restore all@2026-05-30
dbvault restore citymarket@2026-05-30
```

## Setup

```bash
npm install
```

Add the shell function to your `~/.bashrc` (see `sample.sh`), then:

```bash
source ~/.bashrc
```

Run as a daemon with PM2:

```bash
pm2 start ecosystem.config.js
```

## S3 Bucket Structure

```
db-vault-5421/
  backups/                              ← 15-min backups, expire after 8 days
    2026-05-21T10-00-00-000Z/
      citymarket-bak.sql
      weer-bak.sql
      ...
  daily/                                ← daily snapshots, expire after 30 days
    2026-05-21/
      citymarket-bak.sql
      weer-bak.sql
      ...
```

## Object Lock & Retention

Daily snapshots (`daily/`) are written with a 7-day COMPLIANCE object lock — no one can delete or overwrite them until the retention period expires, including root. `backups/` objects have no lock and are freely deletable.

The lifecycle and lock windows for `daily/` are deliberately staggered so cleanup always happens after the lock expires:

- **7 days** — COMPLIANCE lock duration. Objects cannot be deleted during this window.
- **8 days noncurrent** — when a `daily/` object is overwritten, the old version becomes noncurrent and is cleaned up 1 day after its lock expires.
- **30 days** — current version expiry. Well beyond the 7-day lock window.

#### Example:

- Day 0: daily backup written, 7-day lock starts and no one can delete or update it
- Day 7: lock expires
- Day 30: lifecycle deletes it

## IAM Policy

The EC2 instance role should have this policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::db-vault-5421"
    },
    {
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject",
        "s3:AbortMultipartUpload",
        "s3:PutObjectRetention"
      ],
      "Resource": "arn:aws:s3:::db-vault-5421/*"
    }
  ]
}
```

Currently you will not need the s3:ListBucket permission. You will only need it if you want to list objects in the bucket and then grab the latest one so that simply running "dbvault restore citymarket" without the timestamp will work. But that feature is not implemented yet, so you can omit it for now if you want but we kept it in the policy for reference.

## Infrastructure

Managed via Terraform in `lifecycle.tf`: S3 versioning, object lock configuration, and lifecycle rules.
