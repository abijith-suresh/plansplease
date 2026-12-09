# @plansplease/storage

Private daemon-owned SQLite metadata and immutable document-file storage. It is
not a published API. The daemon and publication coordinator combine these
boundaries; physical file methods are not a document-serving API.

## Ownership and publication

The file store owns absolute documents and staging directories. It stages regular
`.html` or `.htm` files up to 10 MiB, then publishes with an atomic no-replace
hard link on supported local filesystems. It does not fall back to copying or
overwriting a destination. The publication coordinator inserts immutable SQLite
metadata only after the file is finalized. Published reads require a metadata
row, so an orphan file is not visible as a document.

Filesystem and SQLite operations do not share an atomic transaction. A crash can
leave a staged file, a finalized file without metadata, or duplicate staging
after metadata commits. Reconciliation handles known states; ambiguous files,
rows, and locks are retained and reported for recovery rather than removed by
guessing. Compensation uses the identity capability captured at finalization,
not a document-ID pathname. Callers must preserve targets when the typed
finalization result says recovery policy is `retain`.

On POSIX, the store syncs file data and syncs target and staging directories when
the filesystem and Node support directory `fsync`. A target-directory sync
failure removes the unpublished target; after that sync succeeds, a later
staging cleanup sync failure retains the target. Windows has no Node directory
sync API, so file sync and hard-link behavior remain but directory-entry crash
durability is not promised. There is no cross-platform guarantee against a
malicious same-user process racing filesystem paths; Node also cannot inspect
Windows ACLs or classify all reparse points. Windows deployments must provision
an account-owned app-data directory that other users cannot write.

There is no size cap or expiry by default. A caller can pass an optional cap,
counted as the plain sum of stored snapshot sizes, when admitting metadata; it
does not bound physical disk use, staging, or orphan files. Cleanup reconciles
storage in a single pass, removes expired snapshots only when a pass is given an
expiry in days, keeps snapshots with active read leases, and removes stale
staging files. `settings-file` reads and atomically replaces the user's
`settings.json`; an invalid file is an error, never a silent default.


## Snapshot management

The daemon composes `createSnapshotManagement` with its already-open stores.
Inventory uses bounded SQLite pages of at most 100 rows and never enumerates
files or records document access. Usage is the plain sum of stored snapshot sizes.
Clients never open SQLite for inventory, usage, or timeout estimation.

Deletion by ID looks up current metadata, observes physical file identity,
then rechecks metadata under the file store's target lock. That operation
refuses active read leases before changing metadata. Publication, cleanup and
deletion share the daemon's mutation gate. Cancellation cannot interrupt the
metadata-to-file deletion boundary.

SQLite and filesystem deletion cannot commit atomically. Metadata removal is
the visibility fence; a later unlink/sync failure reports partial progress and
leaves the file for the next cleanup pass. Metadata
acknowledgement failures remain partial unless a read proves the snapshot is
still retained, in which case retrying deletion is safe. The coordinator never
restores a row or claims uncertain physical bytes were reclaimed. `not_found`
only means metadata is absent and does not claim that physical residuals are gone.
