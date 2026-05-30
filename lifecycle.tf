terraform {
  backend "s3" {
    bucket = "udcc-terraform-state-2341"
    key    = "dbvault/lifecycle.tfstate"
    region = "us-east-2"
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = "us-east-2"
}

resource "aws_s3_bucket_versioning" "db_vault" {
  bucket = "db-vault-5421"
  versioning_configuration {
    status = "Enabled"
  }
}

# COMPLIANCE mode: no one (including root) can delete or overwrite a version
# until its retention period expires. Requires versioning. 
# We do this to protect our backups from accidental deletion or overwriting (for example if we get hacked).
resource "aws_s3_bucket_object_lock_configuration" "db_vault" {
  bucket              = "db-vault-5421"
  object_lock_enabled = "Enabled"

  depends_on = [aws_s3_bucket_versioning.db_vault]
}

resource "aws_s3_bucket_lifecycle_configuration" "db_vault" {
  bucket = "db-vault-5421"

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