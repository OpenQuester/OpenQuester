#

```bash
## Environment type ("dev" | "prod" | "test")
ENV=

# Production requires exact, comma-separated browser origins. Include scheme,
# hostname and any non-default port. No paths, trailing slashes or wildcards.
# Include the app origin even when the API also serves the web app.
# Local development and tests allow "*" when no list is set.
CORS_ORIGINS=https://openquester.app,https://dev.openquester.app
# Optional override for Socket.IO. Defaults to CORS_ORIGINS.
# Discord Activity adds its own exact origin when enabled.
SOCKET_IO_CORS_ORIGINS=
# Keep SameSite=Lax for ordinary sessions, including Pages and same-site hosts.
# Set true only for a trusted web app on a separate site that needs a
# SameSite=None Secure session. Activity uses a separate partitioned cookie.
SESSION_CROSS_SITE=false
# Enabling the Socket.IO admin UI requires both credentials.
SOCKET_IO_ADMIN_UI_ENABLE=false
SOCKET_IO_ADMIN_UI_USERNAME=
SOCKET_IO_ADMIN_UI_PASSWORD=
# Comma-separated list of admin emails that should receive all permissions on startup
ADMIN_EMAILS=
# Public Discord application id, served to clients in the provider list of
# GET /v1/auth/settings. Empty turns Discord sign-in off
DISCORD_CLIENT_ID=
# Server-only Discord application secret. With DISCORD_CLIENT_ID it turns on the
# Discord Activity (POST /v1/auth/discord/activity exchanges the Activity's code)
DISCORD_CLIENT_SECRET=
# Optional bot token of the same application. When set, a call's lobby (and its
# password) only goes to people Discord lists in that Activity instance
DISCORD_BOT_TOKEN=

# Domain (full) to which cookie will be assigned
API_DOMAIN=

# Built web app (web/dist) to serve for every non-API path. The Docker image sets
# /app/web. Hosts outside API_DOMAIN (e.g. dev.openquester.app) get a host-only cookie.
WEB_APP_DIR=

## DB variables
DB_TYPE=
DB_NAME=
DB_USER=
DB_PASS=
DB_HOST=
DB_PORT=

# InfluxDB 3 metrics connection URL
# Format: http://<host>:<port>/?token=<TOKEN>&database=<DB_NAME>
INFLUX_URL="http://localhost:8181/?token=YOUR_INFLUX_TOKEN&database=openquester"


# Redis
REDIS_USERNAME=
REDIS_PASSWORD=
REDIS_HOST=
REDIS_PORT=
REDIS_DB_NUMBER=

# Logs
# "trace" < "debug" < "info" < "warn" < "error";
LOG_LEVEL=

# "all" or boolean or "query" | "schema" | "error" | "warn" | "info" | "log" | "migration"
# More about DB logging: https://typeorm.io/logging#logging
DB_LOGGER=

## Storage
# e.g. "s3"
STORAGE_TYPE=
# e.g. "minio"
STORAGE_NAME=

# Folder in S3 bucket that will be ignored by the cleanup job (e.g., "protected/" or folders of another project)
IGNORE_S3_FILES_CLEANUP_FOLDER="protected/"

# Cron expression for S3 cleanup job (default: "0 0 2 * * *" - daily at 2 AM UTC)
# Format: second minute hour day-of-month month day-of-week
# Examples: "0 0 2 * * *" (daily 2 AM), "0 0 */6 * * *" (every 6 hours), "0 * * * * *" (every minute - testing only)
CRON_S3_CLEANUP_EXPRESSION="0 0 2 * * *"

# S3

# Should include http(s). Used to create connection to S3, so this is required even if S3_USE_SUB_DOMAIN_BUCKET_FORMAT is true
S3_ENDPOINT=
# Should include http(s) and bucket name as subdomain, e.g. https://bucket.s3domain.com
# This is not required if S3_USE_SUB_DOMAIN_BUCKET_FORMAT is false
S3_URL_PREFIX=

# If true, use subdomain bucket format for S3 URLs (e.g. https://bucket.s3domain.com/file-path which is S3_URL_PREFIX/file-path)
# If false, use path-style (e.g. http://localhost:9000/bucket/file-path which is S3_ENDPOINT/S3_BUCKET/file-path)
S3_USE_SUB_DOMAIN_BUCKET_FORMAT=

# Bucket is required even if S3_USE_SUB_DOMAIN_BUCKET_FORMAT is true, same as all other variables
S3_BUCKET=
S3_USE_SSL=
S3_PORT=
S3_ACCESS_KEY=
S3_SECRET_KEY=

# Redis performance logging.
# Modes:
# - slow: log only Redis operations taking REDIS_SLOW_LOG_MS or longer.
# - all: log every Redis operation with timing.
# - off: disable Redis performance logging.
REDIS_PERF_LOG_MODE=slow
REDIS_SLOW_LOG_MS=50

# Single-instance restart recovery. Default is true for the historical
# single-server deployment. Replicated deployments must explicitly set false so
# one instance restart does not mutate games, timers, or socket sessions owned by
# other live instances.
STARTUP_RECOVERY_ENABLED=true

```
