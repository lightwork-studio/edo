terraform {
  required_version = "~> 1.13.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.28.0"
    }
    github = {
      source  = "integrations/github"
      version = "~> 6.13.0"
    }
  }

  backend "local" {}
}

variable "cloudflare_account_id" {
  type        = string
  description = "Cloudflare account that owns Edo's catalog bucket and Worker."

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.cloudflare_account_id))
    error_message = "Use the 32-character Cloudflare account ID."
  }
}

provider "github" {
  owner = "lightwork-studio"
}

resource "cloudflare_r2_bucket" "catalogs" {
  account_id    = var.cloudflare_account_id
  name          = "edo-catalogs"
  jurisdiction  = "default"
  storage_class = "Standard"

  lifecycle {
    prevent_destroy = true
  }
}

locals {
  environments = {
    catalog-production        = "EDO_R2_ACCOUNT_ID"
    catalog-worker-production = "EDO_CLOUDFLARE_ACCOUNT_ID"
  }
}

resource "github_repository_environment" "catalog" {
  for_each    = local.environments
  repository  = "edo"
  environment = each.key

  deployment_branch_policy {
    protected_branches     = false
    custom_branch_policies = true
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "github_repository_environment_deployment_policy" "main" {
  for_each       = github_repository_environment.catalog
  repository     = each.value.repository
  environment    = each.value.environment
  branch_pattern = "main"
}

resource "github_actions_environment_variable" "account" {
  for_each      = github_repository_environment.catalog
  repository    = each.value.repository
  environment   = each.value.environment
  variable_name = local.environments[each.key]
  value         = var.cloudflare_account_id
}
