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

resource "aws_s3_bucket_lifecycle_configuration" "db_vault" {
  bucket = "db-vault-5421"

  rule {
    id     = "expire-15min-backups"
    status = "Enabled"

    filter {
      prefix = "backups/"
    }

    expiration {
      days = 7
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
  }
}