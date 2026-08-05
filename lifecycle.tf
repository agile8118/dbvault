terraform {
  backend "s3" {
    bucket = "udcc-terraform-state-9123"
    key    = "dbvault/lifecycle.tfstate"
    region = "us-east-1"
    use_lockfile = true
    encrypt      = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = "us-east-1"
}

variable "db_vault_bucket" {
  type = string
}

resource "aws_s3_bucket" "db_vault" {
  bucket = var.db_vault_bucket
  object_lock_enabled = true
}

resource "aws_s3_bucket_versioning" "db_vault" {
  bucket = aws_s3_bucket.db_vault.id
  versioning_configuration {
    status = "Enabled"
  }
}

# COMPLIANCE mode: no one (including root) can delete or overwrite a version
# until its retention period expires. Requires versioning. 
# We do this to protect our backups from accidental deletion or overwriting (for example if we get hacked).

# Uncomment this resource if you want to enforce a default retention for all objects in the bucket. Otherwise only daily 
# backups will have the 7-day retention specified in app.js. The 15-minute backups will not have any retention and can be deleted immediately. 

# resource "aws_s3_bucket_object_lock_configuration" "db_vault" {
#   bucket = aws_s3_bucket.db_vault.id

#   rule {
#     default_retention {
#       mode = "COMPLIANCE"
#       days = 7
#     }
#   }

#   depends_on = [aws_s3_bucket_versioning.db_vault]
# }

resource "aws_s3_bucket_lifecycle_configuration" "db_vault" {
  bucket = aws_s3_bucket.db_vault.id

  depends_on = [aws_s3_bucket_versioning.db_vault]

  rule {
    id     = "expire-15min-backups"
    status = "Enabled"

    filter {
      prefix = "backups/"
    }

    expiration {
      days = 7
    }

    noncurrent_version_expiration {
      noncurrent_days = 8
    }
  }

  rule {
    id     = "expire-daily-backups"
    status = "Enabled"

    filter {
      prefix = "daily/"
    }

    expiration {
      days = 30
    }

    noncurrent_version_expiration {
      noncurrent_days = 8
    }
  }
}