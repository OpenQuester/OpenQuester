# Storage limits

Status: **built** (migration 0.26.0). Decisions taken by the project owner:
shared files count for every user who uses them, the defaults below apply
with admin overrides per group and per user, and guests may store an avatar
with automatic cleanup of their files and accounts.

## Model

- The lowercase 32-digit MD5 identifies one file row and one S3 object.
  Input may use uppercase hex and one alphanumeric extension. Links, sizes,
  usages and game snapshots all use the digest. Conflicting size declarations
  for the same digest are charged at the largest declared value.
- Migration 0.34.5 redirects every usage, avatar and package reference to the
  same row before removing aliases. It locks writes to the file table and
  all six referencing tables, so schedule a maintenance window and stop old
  writers before upgrading. It keeps the most recently verified size
  and the newest creation time for cleanup. Rollback removes the constraints,
  but cannot recreate old aliases or IDs. Retain a backup for a full rollback.
- `file.size` holds each file's bytes: declared by the uploader
  (`fileSizes` in `POST`/`PUT /v1/packages`), then confirmed from storage
  (`size_verified_at`) by `HeadObject` on the user's next upload and by the
  nightly bucket listing. The same confirmation decides whether a package's
  upload is finished (`docs/specs/package-upload-state.md`).
- **A user's usage** is the sum of distinct MD5s referenced by packages they
  wrote plus their avatar (`StorageRepository.getUserFiles`). A file in
  several of your packages counts once; a file someone else also uses counts
  for both of you.

## Groups and limits

A user's group is derived, never stored: `guest` (is_guest), `admin`
(manage_permissions), `moderator` (admin_panel_access), else `user`.
Limits live in the `storage_limit` table, one row per group; null means no
limit. `user.storage_quota_bytes` overrides the total for one user.

| Group | Total | Package | Picture | Sound | Video |
| --- | --- | --- | --- | --- | --- |
| guest | 20 MB | 0 | 5 MB | 0 | 0 |
| user | 1 GB | 500 MB | 10 MB | 20 MB | 100 MB |
| moderator | 1 GB | 500 MB | 10 MB | 20 MB | 100 MB |
| admin | none | none | none | none | none |

`S3_BUCKET_QUOTA_BYTES` (optional) caps the whole bucket: new uploads are
refused with 507 at 95 %, admins excepted. Games keep working.

## Enforcement

`StorageQuotaService.assertPackageFits` runs in `POST /v1/packages` and
`PUT /v1/packages/{id}` before any upload link is issued. Over a limit the
API answers **413** with a message naming the limit and the sizes, for
example "This package's media is 620 MB; the limit for one package is
500 MB." Edits are charged to the package's author, and the package being
replaced does not count against itself.

New packages and full content replacements can reference up to 1,000 distinct
stored file names, including logos, question and answer attachments, and
choice images. The API returns 413 before verifying declared sizes or saving
content if the count exceeds the limit. Existing packages can still be read
and their existing uploads completed.

On an upload, previously declared file sizes are confirmed before evaluating
file and package limits, so that upload uses any newly measured storage sizes.

Every explicit avatar selection in `PATCH /v1/me` requires a fresh storage
measurement. A missing or empty object returns 400, an unavailable storage
check returns 503 and exceeding picture or account limits returns 413.
The previous avatar and its usage remain unchanged on failure. A file row,
a presigned link or a nightly measurement alone never assigns an avatar.
Replacement excludes the old avatar's usage, but the old file still counts
if one of the user's packages references it. The new avatar counts once even
when it is already used in their packages.

## Upload reservations

`POST /v1/files/{filename}` requires a session (guests included) and a JSON
body with a positive integer `size` in bytes. Use the final encoded length.
This standalone route applies the account's image limit. Package create and
replacement use `fileSizes` and persist each approved length on that package's
usage for resume. A missing or zero length yields no PUT grant.

Migration 0.34.6 adds `upload_reservation` and `file_usage.upload_size`.
Before signing, a PostgreSQL transaction serializes admission to the shared
bucket. It charges the maximum of referenced and reserved bytes for each
digest once per account and once globally. Editing another author's package
charges the author. A refused budget rolls back the associated writes.
The account can have up to 16 standalone and 2,000 total unexpired distinct
digests (two full packages). Renewing a digest reuses its slot. Admission
returns 413 for size limits, 429 for the count limit and 507 for the bucket.

PUT signatures bind Content-Length, Content-MD5 and If-None-Match. Links
last at most two hours. An accepted object replaces the pending charge for
the same digest. A live link remains accounted for if its original reference
is removed. Every five minutes the upload job releases up to 1,000 expired
reservations and passes abandoned files through the shared cleanup checks.
Drain existing unsigned-length links before relying on the new limits.

Clients that send no `fileSizes` are checked with the
sizes already known at creation. Before new or replaced content becomes
`ready`, every referenced file must have a storage-confirmed size and the
file, package, author's total, and bucket limits are checked again. This
includes logos, question/answer media, and choice images. Missing or false
declarations cannot make over-quota content playable. The upload state
endpoint returns 413 (or 507 for the bucket) until it fits. Game creation and
package changes return 409 while the saved status is uploading.

Existing ready packages and running games are not revalidated.

## Cleanup

- Package delete, package edit and avatar change delete files that lost
  their last use (`StorageCleanupService.removeIfUnused`). The file rows are
  locked and checked for uses again just before they are deleted, and only
  the rows actually deleted lose their stored objects, so a package that
  starts using a file meanwhile keeps it.
- `DELETE /v1/files/{filename}` detaches only the caller's matching avatar and
  its user usage in a transaction. A moderator with `delete_file` may act on
  another account only when the owner is unambiguous. The same cleanup checks
  apply after detaching, including when a package no longer exists.
- Active game package snapshots retain their media even after the source
  package is edited or deleted. Cleanup checks the snapshot's `files` index;
  older snapshots without that index are read from their metadata and full
  question fields. Reads do not renew the snapshot TTL. Once the last snapshot
  is removed or expires, the files become eligible for later cleanup.
- Nightly (`S3FilesCleanupJob`, `CRON_S3_CLEANUP_EXPRESSION`):
  unused files older than 24 hours are deleted. The listing records sizes
  only at canonical media paths. Objects there with no file row are removed
  after checking running games and rechecking for new rows. Other keys and
  the configured ignored folder are left alone.
- Nightly (`GuestCleanupJob`, `CRON_GUEST_CLEANUP_EXPRESSION`, default 4 AM):
  guests not seen for `GUEST_INACTIVE_DAYS` (default 30) are deleted with
  their avatar. Each batch is removed in a database transaction, followed by
  one bulk cleanup of avatars that have no remaining references. A guest who
  appears in game statistics or owns a package is marked deleted instead,
  preserving scores, game history and package attribution. `user.last_seen_at` is
  written at most hourly by the auth middleware.

## API and UI

- `GET /v1/me/storage`: usage, quota and limits. Shown as a bar in My
  packages and on the upload review.
- `GET /v1/admin/api/storage` (admin_panel_access): bucket usage, group
  limits, the 20 heaviest users.
- `PUT /v1/admin/api/storage/groups/{group}` and
  `PUT /v1/admin/api/storage/users/{id}` (manage_storage): edit limits and a
  user's own quota. The admin panel's Storage tab drives both.
