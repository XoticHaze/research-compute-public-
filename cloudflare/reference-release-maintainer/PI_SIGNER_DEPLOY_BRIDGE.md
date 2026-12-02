# Neutral Pi signer deployment bridge (source candidate)

Reuses existing neutral authority, release maintainer, existing private Service Binding and Durable Object ledger class. No new Worker/DO class, signer key, arbitrary target, self-deploy, public endpoint or broad credential. All bridge flags default OFF. The existing Pi signer source successor adds the named private read-only `PiSignerMaintenanceReadback` entrypoint, separately reviewed in #2219. Its binding on the maintainer is explicit, and it cannot issue or authorize a root grant.

The authority verifies a distinct independently admitted Ed25519 deployment-review SPKI and domain, never the Pi root key or Git authorship. The maintainer only uses a separately enrolled `PI_SIGNER_EDITOR_TOKEN` for the fixed neutral research-compute-public Worker. Existing broker token stays broker-only. Owner-admitted `PI_SIGNER_BRIDGE_QUEUE_TOKEN` custody is separate from approval. Reuse eligible existing credentials only after scope/readback; no new token created here.

## Recurring transaction

1. Existing authority cron consumes fixed private Git `pi-node-inbox:pi-node/signer-deployment-proposal.json` (prepare/stage/promote, exact typed shape). Prepare verifies the three fixed immutable public modules and reads active/latest version, DO binding, runtime exports, ingress and schedules. Only hashes/identity leave provider-side custody.
2. Independently approved stage binds source/file/package SHA256s, exact predecessor/snapshot, request ID, expiry. Maintainer consumes a target-serialized reservation, checks exact source and live metadata, uses fixed direct version API and strict inheritance (no promotion), stores immutable receipt. Provider capability for unchanged exports must be independently validated before native activation.
3. Separate independent promotion review binds stage receipt hash, staged version, same source/package/snapshot and predecessor. Maintainer must reach the incumbent private readback, verify exact enrolled root fingerprint and safe identity/purpose booleans, probe anonymous denial, validate stage metadata, consume separate reservation, promote 100% exact version, verify active configuration, latest version, private readback and anonymous denial. If post-promotion fails, only the exact predecessor may be conditionally restored if the current active is the candidate and no foreign deployment is observed. Any failure retains target lock; no automatic replay, generic unlock, or deletion.
4. A verified promotion terminal releases only the target lock, not the immutable request history. The next fresh reviewed deployment can proceed. Both stage and promotion terminal receipts can be exported after review expiry without replay to `pi-node-outbox:pi-node/signer-deployment-results/<id>.json`; Git writes are create-only and checked by readback. The separate owner-browser positive acceptance is not claimed by private RPC or provider metadata.

## Existing independent review issuer adapter

The fixed `pi-signer-deploy-review-command.mjs` source is a separate purpose adapter for the existing independently admitted `/var/lib/commandcenter/pi-release-issuer` account. It refuses CI/non-Linux execution, requires the existing protected key and separate owner-approved `signer-deploy-reviewer-admission.json`, reads the inert `pi-node/signer-deployment-review-intent.json` from the fixed private inbox, and requires the independently generated exact hash-bound local `signer-deploy-reviews/<request_id>.json`. It fsyncs one-use review bindings under `signer-deploy-review-bindings` before CAS publication of the signed typed proposal. Same-ID publication is idempotent and the prior proposal needs its own terminal before replacement. The public key projection never returns private bytes. Reuse existing approved key/host/timer only after this distinct purpose is admitted; no key is generated and no local review is produced from Git. The command has source/fixture coverage, not native host acceptance. An independently operating review producer still has to originate exact review records; the command cannot manufacture them.

## One-time protected admission (not performed)

Independently authenticate neutral provider owner once. Review/approve and install source of existing signer (including private readback entrypoint) and existing authority/maintainer pair; preserve all existing DO namespaces, keys, Access, cron and queue bindings. Old signer does not have the private readback; never bypass the incumbent identity guard just to bootstrap. Prefer recovered already admitted provider route; owner-authenticated direct exact deploy is fallback for initial readback installation only. Explicitly enroll exact signer-specific Editor and fixed private queue custody, verify independent deployment review producer/key role, provider stage semantics and private service-binding identity. No GitHub Actions production deploy or broad neutral bearer in public CI. Do not enable bridge flags until these native checks pass. First protected deployment is separate from root install/history purpose activation.

**Remaining:** live provider/credential/reviewer enrollment, protected first bootstrap and two actual repeat stage/promotion transactions; independently reconciled recovery/unlock for failed transactions remains an attended exception (no generic release). Root history/bootstrap release and Gateway recovery remain independently gated. Synthetic tests and dry-run are not native acceptance.

## Cloudflare-native exact review alternative (owner-directed correction)

The independent Linux reviewer is **optional**, not an initial Pi-recovery
prerequisite or a required host for this deployment bridge. Existing root
installation uses the deployed Pi owner signer and its own exact approvals.
The existing maintenance authority can instead use its independently
administered **provider-side** configuration and existing AuthorityState
P-256 key. No new host, signing key, Worker, queue or public endpoint.

For this mode, an authorized neutral administrator explicitly enrolls the
existing authority key ID for the new domain and enables
`PI_SIGNER_NATIVE_REVIEW_ENABLED` and the existing review gate. The
administrator supplies distinct exact canonical claims SHA256 pins in
`PI_SIGNER_NATIVE_STAGE_CLAIMS_SHA256` and
`PI_SIGNER_NATIVE_PROMOTE_CLAIMS_SHA256`. The fixed Git proposal's review
field is then `{schema:"commandcenter.neutral.pi_signer_native_review_intent.v1",claims}`.
Git transport cannot supply or modify owner pins. The existing authority cron
requests a domain-separated signature from its private DO; the DO records the
exact signed envelope create-once, and the existing private verification RPC
checks current pin, expiry, enrolled key, signature and committed envelope
before stage or promotion. All predecessor, receipt, queue, Editor scope,
rollback and deployment gates are unchanged.

Both modes default OFF until proper owner enrollment. This alternative removes
a Linux reviewer dependency, **not** protected review. Exact per-action pins
still require independently authorized provisioning; fully unattended policy
approval beyond those pins remains a distinct admission, not a claimed result.
No live deployment or key enrollment is implied by this source change.
