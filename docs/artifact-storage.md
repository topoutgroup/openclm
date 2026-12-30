# Artifact storage

Agreement evidence uses the `ArtifactStorage` capability in `apps/api/src/artifact-storage.ts`. Domain records contain an opaque storage key and SHA-256 digest; they do not contain bucket names, cloud URLs, or provider SDK types.

Each executed revision retains a signing snapshot, frozen signing PDF, sealed executed PDF, validation report, standalone completion certificate, and completion manifest. The repository enforces one canonical record per agreement/kind/revision/content hash; concurrent finalization callers receive that canonical record rather than creating alternate evidence sets.

Word files for templates and agreements use the same storage under `<entity>/documents/<sha256>.docx`, with their keys in the `documents` table. Back them up with the evidence: an agreement in review cannot be previewed or signed without its file.

PDFs of contracts signed on other platforms are stored under `<entity>/external-contracts/<contract>/`, with their keys in the `external_contract_files` table. They are the company's own copies, not signing evidence, so replacing or deleting one removes its bytes.

## Built-in adapters

- `database` stores base64 content in the artifact metadata record. It is convenient for tests and local development and is rejected by production configuration.
- `filesystem` stores content-addressed, write-once files beneath `ARTIFACT_STORAGE_PATH`. Reusing a key with different bytes fails. This works with a durable local disk or mounted persistent volume, but the volume provider must supply backup, replication, encryption, residency, and retention guarantees.

## Adapter contract

An adapter implements four operations:

1. `put(key, bytes, expectedSha256)` writes immutable bytes or verifies that identical bytes already occupy the key.
2. `get(...)` returns bytes and verifies the stored SHA-256 digest before release.
3. `healthCheck()` reports whether the backend is reachable for readiness checks.
4. `remove(key)` deletes a file. It is used when a contract signed elsewhere is replaced or deleted, and when an administrator deletes an agreement under the rules below. Removing a missing file must succeed.

Cloud-specific concerns stay inside the adapter. A GCS adapter may use generations and retention policies; OCI may use Object Storage retention rules; an S3-compatible adapter may use object lock; and an Arweave adapter may return a transaction identifier as the opaque key. An adapter must not report a successful write until the durability level required by the deployment has been reached.

Permanent networks such as Arweave are not interchangeable with deletable object stores. Contract artifacts contain personal and commercially sensitive information, while privacy, erasure, legal-hold, and retention duties can conflict with irreversible public persistence. An Arweave adapter therefore needs a separately approved threat/privacy model—normally including client-side envelope encryption and off-chain key control—and legal review must confirm whether loss of a decryption key satisfies the applicable disposal obligation. Do not upload plaintext agreement artifacts to a public permanent network.

`ARTIFACT_RETENTION_DAYS` records the earliest permitted disposal date on every artifact; the default is seven years. An installation owner can change it in the app, which then wins over the variable and applies to files stored from then on. Nothing is deleted automatically: artifacts stay after that date until an administrator deletes the contract. `legalHold` on any artifact blocks deletion of its agreement; the app has no screen for setting it. Infrastructure retention must be at least as long as the recorded application retention.

## Exporting and deleting contracts

People who can read contracts can select up to 500 on the Agreements page and export them as one ZIP: a folder per contract plus `contracts.csv`. Executed agreements include the sealed PDF, certificate and evidence. A file that cannot be read, or that would take the ZIP past 3.5 GB, is noted in the list instead of failing the export.

Only administrators can delete. Each contract is checked and deleted on its own, so one refusal does not stop the others:

- An agreement that is in review or out for signature must be closed first.
- An agreement anyone has signed stays until the latest retention date on its artifacts. A shorter installation setting does not change dates already recorded.
- An agreement on legal hold, or with emails or webhooks still queued, stays.
- Drafts that were never signed, and contracts signed elsewhere, can be deleted at any time.

Deletion removes the record, its evidence, comments, invitations and notifications in one database transaction. Files are removed afterwards, and retried hourly until that succeeds. The `contract_deletions` table keeps the title, counterparty, status, signing date, SHA-256 of the signed file, who deleted it and when. The hash-only audit events stay, with a final `agreement.deleted` event. Administrators see the log under **Settings, Deleted contracts**.

Deletion does not reach database or volume backups, copies exported to Google Drive, people's profiles, or earlier versions of a Word file that was replaced while drafting. The public verification link and the other party's access stop working, and the agreement no longer satisfies an integration's `agreement_executed` condition.

The current filesystem adapter is sufficient for deployment testing with a backed-up volume. Before relying on evidence retention, select a backend and add its adapter plus provider-specific integration tests and infrastructure policy checks.
