#!/usr/bin/env bash
set -euo pipefail

production_env=${1:-.env.production}
if [[ ! -f "$production_env" ]]; then
  echo "Production environment file not found: $production_env" >&2
  exit 1
fi

read_value() {
  local key=$1
  sed -n "s/^${key}=//p" "$production_env"
}

release_sha=$(read_value RELEASE_SHA)
domain=$(read_value DOMAIN)
if [[ ! $release_sha =~ ^[a-f0-9]{40}$ ]]; then
  echo 'RELEASE_SHA must be the full tested commit SHA' >&2
  exit 1
fi
if [[ ! $domain =~ ^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$ || $domain == 'technews.example.com' ]]; then
  echo 'DOMAIN must be a real DNS name for the HTTPS site' >&2
  exit 1
fi
if [[ $(git rev-parse HEAD) != "$release_sha" ]]; then
  echo 'The checkout does not match RELEASE_SHA' >&2
  exit 1
fi
if [[ -n $(git status --porcelain) ]]; then
  echo 'The release checkout has uncommitted changes' >&2
  exit 1
fi

docker compose -f docker-compose.prod.yml --env-file "$production_env" config --quiet
docker compose -f docker-compose.prod.yml --env-file "$production_env" up -d --build
docker compose -f docker-compose.prod.yml --env-file "$production_env" ps

echo "Release started for $domain at $release_sha"
echo "Run: TECHNEWS_SMOKE_URL=https://$domain TECHNEWS_EXPECTED_SHA=$release_sha npm run e2e:smoke -w @technews/frontend"
