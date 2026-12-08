# TechNews on AWS EC2: first beta launch

This runbook expands [the production deployment guide](06-deploy.md) for one Ubuntu EC2 instance. It assumes a domain, one named operator, managed Temporal, Firebase Authentication, Gemini, and a private S3 backup bucket. Replace `APP_DOMAIN`, `ELASTIC_IP`, `KEY_FILE`, `BUCKET_NAME`, and `RELEASE_SHA` in commands with your own values. Keep credentials out of Git, tickets, screenshots, and shell history. Do not invite readers until the gates in step 7 pass.

## 1. Freeze and test one release

1. Review `git status --short`, the diff, and every untracked file. Stage only intended source, tests, docs, and deployment configuration. `.env.production`, EC2 key pairs, local backups, and build output must stay ignored.
2. Commit and push the intended changes. Note the full `git rev-parse HEAD` SHA. Run the [CI workflow](../.github/workflows/ci.yml) on that SHA and wait for typecheck, unit and integration tests, formatting, coverage, audit, image builds, secret scan, container scans, and CodeQL to pass. CI does **not** currently run Playwright, so run `npm run e2e -w @technews/frontend` in an environment with Chromium installed before calling the release tested.
3. Resolve the remaining application launch blockers, especially article backlog fairness and digest retries, then repeat the tests against the resulting SHA. The [UI review](ui-production-research.md) also records human device and accessibility checks still needed. A Git push by itself is not a release gate.
4. Record the tested SHA and keep it for rollback. If you create a tag, point the tag at this SHA and push it only after CI passes.

**Done when:** the same SHA passed CI, browser checks, and staging reader flows. Never build production from a different or uncommitted revision.

## 2. Create AWS storage, backup access, and the instance

1. Pick the AWS Region near the first readers, set an AWS budget alarm, and load-test a staging build before choosing an instance size. Avoid asserting that a particular small instance can build and run all six containers without measurement.
2. In **S3 → Create bucket**, create a bucket in that Region. Keep **Block all public access** enabled; enable **Versioning** and default encryption; add a lifecycle rule for old versions and objects that matches the agreed 24-hour recovery point and retention policy. Record `s3://BUCKET_NAME/technews` as `BACKUP_S3_URI`.
3. In **IAM → Roles**, create an EC2 role with `s3:PutObject` and `s3:GetObject` on `arn:aws:s3:::BUCKET_NAME/technews/*`, plus `s3:ListBucket` on the bucket for backup verification. Do not grant `s3:DeleteObject` to the application instance. Attach that role through the instance profile when launching EC2; no static AWS key is needed on the host.
4. In **EC2 → Security Groups**, allow TCP 80 and 443 from the internet. Allow TCP 22 only from the operator's current public IP (`/32`), or use Session Manager instead. Leave 4000, 27017, 6379, and 7233 closed inbound. The instance needs outbound HTTPS and Temporal gRPC access.
5. In **EC2 → Launch instance**, select a Docker-supported Ubuntu LTS AMI, the tested instance size, an SSH key pair or Session Manager access, the security group, the S3 instance role, and encrypted gp3 EBS storage. Docker named volumes live on the host's EBS filesystem. If using the root volume for data, check its **Delete on termination** setting; preserve it for recovery and still use S3 backups. Wait for both EC2 status checks to pass.
6. In **EC2 → Elastic IPs**, allocate an address and associate it with the instance. In Route 53 or your DNS provider, create an **A** record for `APP_DOMAIN` pointing to that Elastic IP. Add an AAAA record only if IPv6 really reaches the instance. Verify the A record resolves to the Elastic IP before starting Caddy.

**Done when:** you can connect to the instance, DNS points to its Elastic IP, and only 80/443 plus restricted administration are reachable. AWS documents the [EC2 security-group rules](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/security-group-rules-reference.html), [instance roles](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/attach-iam-role.html), [S3 bucket settings](https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html), and [EC2 DNS routing](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-to-ec2-instance.html).

## 3. Install host tools and copy the tested revision

1. Connect using `ssh -i KEY_FILE ubuntu@ELASTIC_IP` (or Session Manager). Apply Ubuntu security updates. Install Git and Docker Engine through Docker's official apt repository, including its Compose plugin. For a fresh supported Ubuntu image, the commands in Docker's current [Ubuntu installation guide](https://docs.docker.com/engine/install/ubuntu/) are:

   ```bash
   sudo apt-get update
   sudo apt-get upgrade -y
   sudo apt-get install -y git ca-certificates curl unzip
   sudo install -m 0755 -d /etc/apt/keyrings
   sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   sudo chmod a+r /etc/apt/keyrings/docker.asc
   sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
   Types: deb
   URIs: https://download.docker.com/linux/ubuntu
   Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
   Components: stable
   Architectures: $(dpkg --print-architecture)
   Signed-By: /etc/apt/keyrings/docker.asc
   EOF
   sudo apt-get update
   sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
   sudo systemctl enable --now docker
   ```

   Follow the official [AWS CLI v2 installation and signature-check instructions](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) for the instance architecture. Do not assume the distribution's `awscli` package is AWS CLI v2.
2. Verify `sudo docker version`, `sudo docker compose version`, `aws --version`, and `aws sts get-caller-identity`. The last command should show the EC2 instance role rather than a personal or root access key.
3. Create a dedicated release directory, clone this repository (use a deploy key if it is private), fetch the release SHA, and check out exactly that SHA:

   ```bash
   sudo mkdir -p /srv/technews
   sudo chown ubuntu:ubuntu /srv/technews
   git clone https://github.com/SriHarsha1590/Technews.git /srv/technews
   cd /srv/technews
   git fetch --tags origin
   git checkout --detach RELEASE_SHA
   git rev-parse HEAD
   git status --short
   ```

   If the repository is private, use the SSH clone URL with a read-only GitHub deploy key instead of the HTTPS URL shown. Confirm the printed SHA matches the tested SHA and the status is empty. Do not run `git pull` on an unknown branch to deploy.
4. Keep `.env.production` in this release directory with mode `0600`; keep the SSH key file off the instance and outside the repo. If collecting credentials on your laptop, transfer the env file with `scp -i KEY_FILE .env.production ubuntu@ELASTIC_IP:/srv/technews/.env.production`, then run `chmod 600 /srv/technews/.env.production` on EC2.

**Done when:** Docker, Compose, and AWS CLI work and the instance contains the tested source revision.

## 4. Provision external services and fill `.env.production`

1. **Temporal Cloud:** create a production Namespace with API-key authentication. In the Namespace page, copy the full Namespace ID (`name.account`) to `TEMPORAL_NAMESPACE`; use **Connect** to copy its gRPC address to `TEMPORAL_ADDRESS`. Create a namespace-scoped service-account API key for the API and worker, and put it in `TEMPORAL_API_KEY`. Allow the EC2 instance's outbound connection to that endpoint. Temporal's [Namespace](https://docs.temporal.io/cloud/namespaces) and [API-key](https://docs.temporal.io/cloud/api-keys) guides describe those controls.
2. **Gemini:** in Google AI Studio, create a production API key and put it in `GEMINI_API_KEY`. Confirm the configured `GEMINI_MODEL` is available to that key; set worker/public daily caps within the quota and budget you accept. The [Gemini quickstart](https://ai.google.dev/gemini-api/docs/get-started) describes key creation and usage reporting.
3. **Firebase:** create a Firebase project, register a Web app, and enable the intended Google and/or Email/Password sign-in methods. Add `APP_DOMAIN` to Authentication's authorized domains. Copy the web config's `apiKey`, `authDomain`, `projectId`, and `appId` into the matching `VITE_FIREBASE_*` fields; set `FIREBASE_PROJECT_ID` to the same project ID. Firebase documents [web app registration](https://firebase.google.com/docs/web/setup) and [Google sign-in](https://firebase.google.com/docs/auth/web/google-signin).
4. **Push:** generate one VAPID key pair with the installed `web-push` package (`./node_modules/.bin/web-push generate-vapid-keys`) and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and a monitored `VAPID_SUBJECT=mailto:...`. Keep the private key stable or existing subscriptions must be renewed. The [web-push project](https://github.com/web-push-libs/web-push) documents key generation.
5. **Database and admin:** copy `.env.production.example` to `.env.production` if it does not exist, set `DOMAIN=APP_DOMAIN`, and generate distinct URL-safe passwords (`openssl rand -hex 32`) for the Mongo root, app, and backup users and Redis. Set `REFRESH_ADMIN_UIDS` to the real Firebase UID allowed to start a pipeline run. Set `BACKUP_S3_URI`, `BOT_INFO_URL`, and the remaining fields in the [template](../.env.production.example). Run `chmod 600 .env.production`. The optional [credential collection wizard](../deploy/collect-production-env.sh) can walk through these values on a trusted laptop.
6. Confirm the filled file has no placeholders or blank required values. Do **not** print the file in logs or run `docker compose config` without `--quiet`: rendered Compose configuration includes secrets. `VITE_*` values are embedded in the web build, so changing them requires a rebuild.

**Done when:** each external service exists, its credentials work, and `.env.production` is private and complete. Never copy production credentials into `.env.example` or GitHub Actions; CI does not need these application secrets.

## 5. Validate and start the stack

From the release directory on EC2, run:

```bash
sudo docker compose -f docker-compose.prod.yml --env-file .env.production config --quiet
sudo docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
sudo docker compose -f docker-compose.prod.yml --env-file .env.production ps
```

The first command catches missing required Compose values and syntax errors; it cannot prove Firebase, Gemini, or Temporal credentials are valid. The second builds the Node 24 API/worker and web images and starts Mongo, Redis, API, worker, web, and Caddy. The third should show API and worker healthy and no restart loop. If it does not, inspect `sudo docker compose -f docker-compose.prod.yml --env-file .env.production logs --tail=100 api worker caddy mongo redis` and fix the named cause. For an old Mongo volume, `deploy/mongo-init.js` will not run again; create the app and backup users without deleting the volume.

**Done when:** Compose services stay up and Caddy serves a valid HTTPS certificate for `APP_DOMAIN`.

## 6. Test the live application and recovery

1. From outside EC2, visit `https://APP_DOMAIN/`, `https://APP_DOMAIN/api/v1/health`, and `https://APP_DOMAIN/api/v1/feed?category=all&limit=20`. Health should report Mongo and Redis; the feed should return JSON. A healthy API with an empty feed is not proof that ingestion works.
2. Check worker logs and the Temporal Cloud UI. On startup the worker creates or updates `pipeline` (every five minutes), `recheck-try-links` (daily), and `digest` (hourly). Confirm a pipeline workflow completes, article counts and feed cards rise, and the next scheduled run also works. A schedule-setup warning or a growing pending backlog is a launch failure.
3. In real browsers on desktop and phone, test sign-in, Saved, History, For you, Ask, Watch, Try it, reader Refresh, and sign-out. Use a real Firebase account, not the mocked browser-test hook. Test the admin dashboard as an allowlisted UID and confirm an ordinary account cannot start the pipeline.
4. Run `sudo ./deploy/backup.sh` on EC2. Confirm a new `technews-*.archive.gz` object appears under `BACKUP_S3_URI` with `aws s3 ls s3://BUCKET_NAME/technews/`. Install a root-owned systemd service and timer on EC2:

   ```ini
   # /etc/systemd/system/technews-backup.service
   [Unit]
   Description=Back up TechNews MongoDB to S3

   [Service]
   Type=oneshot
   WorkingDirectory=/srv/technews
   ExecStart=/srv/technews/deploy/backup.sh
   ```

   ```ini
   # /etc/systemd/system/technews-backup.timer
   [Unit]
   Description=Daily TechNews MongoDB backup

   [Timer]
   OnCalendar=*-*-* 02:00:00 UTC
   Persistent=true
   Unit=technews-backup.service

   [Install]
   WantedBy=timers.target
   ```

   After saving both files, run `sudo systemctl daemon-reload`, `sudo systemctl enable --now technews-backup.timer`, `sudo systemctl start technews-backup.service`, and `systemctl list-timers technews-backup.timer`. Check the service result with `sudo systemctl status technews-backup.service` and its logs with `sudo journalctl -u technews-backup.service`. Set an external alert for service failure or when the newest S3 object is older than 24 hours; a timer alone does not alert anyone.
5. On a **separate disposable deployment**, copy the environment with separate database passwords and run `./deploy/restore.sh s3://BUCKET_NAME/technews/technews-TIMESTAMP.archive.gz`. The restore script uses `--drop`; never use it as a drill against the live database. Compare story and saved-card counts afterward.
6. Send a test digest to a subscribed device and verify it arrives. If a push send fails, inspect worker logs; the current digest implementation still needs transient-failure retry behavior before a public launch.

**Done when:** real users can complete the reader flows, scheduled content remains fresh, and a backup has actually been restored elsewhere.

## 7. Monitoring, invitation, and rollback

1. Choose an external log and alert destination, then wire the optional [Fluentd override](../deploy/docker-compose.logging.yml) or another collector. Import the [Loki](../deploy/alerts.yaml) and [Prometheus](../deploy/prometheus-alerts.yml) alert rules into the matching monitoring service. Scrape `/api/v1/metrics` from inside the Compose network; Caddy intentionally blocks the public metrics route.
2. Add an external HTTPS check of `/api/v1/health` every minute and alert the named operator after repeated failures. Also alert on pipeline failure, stale feed, AI cap, API errors, failed backup, and backup age. Trigger a test alert and make the operator acknowledge receipt.
3. Decide how the invited beta is actually restricted before sharing the address. This app's feed is public by default; an unadvertised URL is not an access-control mechanism. Perform the remaining screen-reader, zoom, and physical-device checks before a public launch.
4. Invite a small cohort only after all checks pass. Watch feed freshness, pending article age, worker restarts, API errors, AI usage, backup age, and digest delivery during the first hours.
5. For each later release, back up, deploy the tested SHA, run the live smoke tests, and watch alerts. To roll back code, check out the previous tested SHA and rerun `up -d --build`. Keep Mongo and Redis volumes intact; verify database compatibility before rolling code back.

**Done when:** alerts demonstrably reach an operator, the beta access decision is implemented, and a previous tested revision is available for rollback.
