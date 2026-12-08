# Deployment files

The root `docker-compose.prod.yml` defines the production containers. The root `Dockerfile` builds the frontend, backend, and Temporal worker images. This directory contains the files they mount or the operator runs:

- `Caddyfile`, `nginx.conf`, `security-headers.inc`: HTTPS routing and static frontend serving.
- `mongo-init.js`: initial MongoDB users.
- `backup.sh`, `restore.sh`: MongoDB backup and recovery using S3.
- `alerts.yaml`, `prometheus-alerts.yml`, `docker-compose.logging.yml`: optional monitoring and log forwarding.
- `collect-production-env.sh`: local helper for preparing a private production environment file.

Follow [the production guide](../docs/06-deploy.md) and [EC2 runbook](../docs/ec2-launch-runbook.md) before starting this stack.
