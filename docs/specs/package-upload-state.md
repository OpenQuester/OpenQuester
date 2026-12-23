# Package upload state

Status: **built** (migration 0.30.0).

## Why

Clients upload media straight to storage with presigned links, so a package
row exists before its files do. A closed tab or a dropped connection used to
leave a package that looked normal but showed "couldn't load" in the game.
Now the server knows whether every file arrived, an unfinished package can't
be played, and its author can finish the upload later.

## Model

- `package.upload_status`: `uploading` or `ready` (existing packages were
  migrated as `ready`). `upload_started_at` records when it last became
  `uploading`. Each content replacement receives a new timestamp; an older
  check cannot mark a newer replacement ready.
- A file counts as stored once `file.size_verified_at` is set. Upload checks
  read sizes with `StorageQuotaService.readStoredSize` and save confirmed
  sizes in one batch, including zero-byte files. The nightly listing can
  also confirm files.
- `POST`/`PUT /v1/packages` save content, source hash and `uploading` status
  together. The status becomes `ready` only when every referenced file is
  confirmed and its measured sizes pass the file, package, author and bucket
  limits. Already confirmed files need no new upload. The response carries
  `uploadStatus`.
- Verification reads the upload version and author, then checks measured quotas
  using only filenames and their media kinds. Logo, question media, answer
  media and choice images are read separately. Detailed reads use a single
  database snapshot with separate relation queries so sibling collections
  cannot multiply each other's rows.
- Public package reads and game creation or package changes use the saved
  status. Verification runs through the author/editor-only
  `GET /v1/packages/{id}/upload` and the five-minute `PackageUploadCheckJob`.
  The job walks recent uploads (started within two days) by ID in batches of
  up to 50, so clients that never report back can still reach `ready`.
- Redis admits one verification per package and two across all API replicas.
  Each verification has a 20-second storage check budget and up to four
  concurrent HEADs. Incomplete checks pause two seconds for that upload
  version. A timeout leaves the remaining files unconfirmed.

## Rules

- `POST /v1/games` and changing a game's package refuse an `uploading`
  package with **409** `package_upload_unfinished`, using the saved counts
  of unconfirmed files. Storage errors keep unconfirmed uploads unplayable.
  The upload endpoint returns **413** for measured quota violations or
  **507** for the bucket. The saved status remains `uploading`.
- Games snapshot the package when created, so a ready package can't become
  unplayable under a running game.
- `GET /v1/packages?uploadStatus=ready` lists only playable packages. The web
  app's public list uses it; an author's own list ("Mine", My packages) shows
  unfinished packages with an "Upload not finished" badge.

## React media preparation

Uploads and editor publications always prepare local media, preserving accepted
editor encodings, animation, small files and unsupported formats. Resuming stored
bytes keeps their hashes; reselected files are prepared only when needed.

The review shows current media size and an approximate encoded size, separate
from archive size. Unknown files keep their original size in the estimate;
encoding and deduplication can change the result. Storage shows a separate
projected segment with a four-second pulse (disabled for reduced motion).
Estimates are advisory; server limits use actual prepared sizes.

## Resuming

`GET /v1/packages/{id}/upload` (author or `edit_package`) returns
`{ id, status, totalFiles, uploadedFiles, missing, uploadLinks, unchecked? }`
with fresh links only for unconfirmed MD5s with positive declared byte lengths
on the current version. Links bind the exact length, digest and no-overwrite
condition. Missing media without a grant stays in `missing`. Replace the content
with its `fileSizes` to authorize transfer, including for older interrupted
uploads. See `storage-limits.md` for reservation limits and expiry.
The optional `unchecked` list identifies
files in `missing` whose presence is unknown after a storage error or timeout.
Both lists use lowercase MD5s, including for legacy
filenames with extensions. Progress counts distinct storage objects. Repeated
references share one HEAD request and one signed link per check.
A check already in progress, cooling down, or made
stale by a replacement returns **429**. If the shared verification slots or
Redis are unavailable it returns **503**. Both responses set `Retry-After: 2`.
The endpoint exposes `Retry-After` to cross-origin clients. The web app retries
these transient failures up to twice. It reports **429** without a retry hint
immediately, including when the account has exhausted its reservations.
A manual retry keeps the selected package ID. After a partial check, the author can check again
without selecting the archive or resending successful uploads. Measured
quota errors remain visible with the saved package. The editor offers hosting
only after confirmation.
If files still need uploading, the web app resumes in this order:

1. Files of an unfinished upload are kept in IndexedDB (`oq-uploads`) per
   package until each is uploaded, so the same browser resumes with one tap
   and without re-encoding.
2. Otherwise the author picks the same `.siq`/`.oq` again. Its media is
   matched to the missing MD5s as it is, then re-encoded the way the first
   upload did. Video encoders can produce different bytes on each run. If a
   confirmed missing file still doesn't match, the client checks the original
   source hash before replacing content (`PUT`, same id). A timeout or storage
   error alone never triggers replacement. The resume page also checks the
   title when package metadata is available.

React reselected files require the same [HTML-removal consent](package-validation-spec.md#editor-ux-requirements)
as new imports. Existing unfinished uploads are not migrated.

## Duplicates

Uploads send `sourceHash`, the MD5 of the parsed package content before
media is re-encoded, after any confirmed HTML removal. Before uploading, the web app asks
`GET /v1/packages?sourceHash=` and, when the same file was uploaded before,
offers to open that package (or finish your own unfinished upload of it)
instead of making a copy; "Upload anyway" stays available. Content saved
from the editor sends `sourceHash: null`, since it no longer matches any file.
