# Book dashboard

The authenticated `/account/dashboard.html` page owns My books, Change requests, Tasks and History. Account security remains on `/account/index.html` in UserPersisto. The catalogue and reader remain public.

The manifest declares `routerAccess.entryPath` as the public server entry. Ploinky validates that declaration against the agent's enabled HTTP routes and uses it when the application is selected for the Router root. The embedded account's sign-out link derives its return destination from the deployed application root and retains the current account page separately for Cancel. Login and logout links carry no `agent` selector: ScriptaHub uses the Router's SSO session, which is the same for every agent on a host, and a host bound to another agent (such as an Explorer host serving ScriptaHub's agent-port mount) refuses a different selector with `auth_route_context_mismatch`. Authentication and logout mutation proofs remain Router-owned.

## Ownership and access

The delegated UserPersisto profile supplies `installationAdministratorId`, the identifier persisted when installation setup completed. ScriptaHub never selects the first visitor, an email address or an arbitrary member of the admin role. Catalogue books are registered once with this owner on authenticated requests; missing provider metadata refuses attribution explicitly. Later catalogue refreshes never replace ownership. New books and forks belong to the authenticated creator, and forks retain their source book ID.

Workspace administrators see every book, including unpublished books, under All books. They have the same book management permissions as the owner. The owner or a workspace administrator can grant or revoke collaborator access by account email. An address that has not joined ScriptaHub appears as a pending invitation. ScriptaHub queues the invitation through EmailAgent and activates collaboration on the first sign-in with the same verified email address. Owners and administrators can revoke pending invitations from the Collaborators dialog.

Invitation emails link to the address and mount path resolved by the Ploinky Router. A localhost link opens on the machine running ScriptaHub. Use the installation's public route when inviting someone on another machine. The notification worker retries delivery failures through the existing notification queue.

Collaborators can read private book history, proposals and documents and submit changes. Any authenticated reader can propose a change to an imported public book. Proposal authors retain access to their own submissions and documents after collaborator access is revoked.

Access events record the acting account and the recipient separately. Edition submission records the requester as its actor. Display names (or verified account emails when names are empty) are resolved for presentation; authorization continues to use stable provider IDs. Existing events without a recorded recipient remain explicitly unidentified. Repeated access requests that do not change access do not create activity events.

## Changes and tasks

### securityFirewall intake

The browser checks text fields and file signatures before sending a contribution. The service independently applies those checks and stores the original form and attachments in private `submission-quarantine`. The dashboard exposes the request's status without a download route for quarantined content.

The managed securityFirewall phase of Add books or Edit book asks ScriptaHub to check its queue. A passed request enters the normal contribution and credit lifecycle. A rejected request shows the specific finding. Administrators review uncertain results in **Administration → Ethics & safety** using the findings. Raw attachments remain private during review. If a submission check cannot finish, the flow displays how many submissions remain for a later run and continues with those already admitted. The securityFirewall agent classifies the submitted text and imagery before a book workflow can claim the request. The generation instructions apply the editorial policy to new material.

Submission UUIDs are idempotency keys. Immutable HMAC-signed intake records and document SHA-256 hashes remain in the private inbox. Database registration occurs after complete file publication; retrying the same submission recovers database registration if interrupted. Altered replays are rejected. Only approved SQLite tasks are eligible for execution; receipt files are not execution instructions.

The shared browser/server upload policy allows up to eight PDF or DOCX documents, 50 MB per document and 100 MB total (decimal bytes). The request reader allows an additional bounded 1 MiB for multipart metadata. The server independently validates sizes and document signatures. Returning from the agreement page carries the stored document bytes into the next draft; missing draft files stop submission explicitly. Validation failures allow retry, while successful submissions remain terminal. Browser UUIDs use Web Crypto randomness without requiring `randomUUID`, so they also work on HTTP LAN deployments. This does not relax Ploinky authentication, browser secure-context requirements for other features, or server authorization.

The dashboard follows the existing `scriptahub:language` event for all eight supported languages and preserves form input when language changes. Browser API URLs are resolved relative to the deployed script location, retaining the Ploinky route prefix and current origin without embedding a deployment hostname, IP or port.

An owner submission is accepted immediately. Another user's submission starts `open`; the book owner or any workspace administrator can accept or reject it, including an administrator reviewing their own contribution. Review preserves decisions on individual annotations. Approving an existing-book change does not create a task or increase the book revision. Several requests can therefore be reviewed against the same published revision.

**Propose changes** opens the revision form for a published book. The same form accepts general revision instructions, source notes, optional PDF or DOCX attachments, and annotations tied to exact passages. An owner or administrator reviewing a contribution can decide on the general changes and each annotation independently. The edition task receives approved instructions with their supporting files and approved annotations.

Book owners, workspace administrators and contributors with an approved request can select **Request edition with approved changes** on the book card when approved changes await publication. This queues one edit task containing all approved requests available for publication. Task membership and immutable request snapshots are written together in an immediate transaction. The client supplies a UUID idempotency key; a retry returns the same edition, even if new approvals arrived meanwhile. At most one queued/running/stopping task is allowed for that book. Later approvals wait for another edition. Failed or cancelled attempts retain their execution history and their approved requests can be included in a new submission.

The executor receives a `requests` array with each request's approved annotations, values, language, base revision and global document indexes. Rejected annotations are not exposed. Private documents are still read from their original HMAC-signed intake records and SHA-256-verified bytes, under the claimed task's executor identity. One edition produces one validated publication package. Revision increases once, only when ScriptaHub records a confirmed publication receipt. Initial book creation remains a separate manuscript/book-proposal task.

Tasks persist their state, timestamps, result and error fields. Approved manuscript tasks can be claimed through the internal MCP service by a configured executor agent. Claiming moves one queued task to running atomically. Owner cancellation changes queued tasks to cancelled, or running tasks to stop_requested. Workers check status between steps and before publication, acknowledge stopped work as cancelled, and record completed or failed results. ScriptaHub also reconciles stop requests on startup and every three seconds, so a failed or absent RoboTeam executor cannot leave an otherwise idle task in Stopping indefinitely. The stop state fences new service operations. Automatic cancellation uses the same atomic finish checks as the executor: it waits for uploading/starting/running/stopping skill jobs and leaves leased, queued or uncertain publications to the publication worker. Confirmed pushes remain completed; cancellation never undoes a published commit. Processing diagnostics remain retained. The existing approval cycle then restores the request, refunds any paid cost idempotently and sends its notification; retry remains blocked until restoration succeeds and its notification is durably queued. Email delivery is retried independently. An AI response already running on the robot may still finish locally, but cannot submit new processing or publication after the stop. The UI does not claim instant process termination.

Librarian feedback without a book remains a received open contribution visible to its author; it does not bypass book approval or enter the executable queue. Existing pre-dashboard inbox records remain intact and are not automatically replayed.

## Persistence and interfaces

`/data/dashboard.sqlite` stores books, known identities, collaborators, immutable change payloads, task state and events. It uses WAL, foreign keys, a five-second busy timeout and immediate transactions. Files remain outside the database; downloads require access checks and hash verification. UserPersisto continues to own identity and credentials.

All routes run through the existing authenticated `/api/*` Router rule and signed method/path/query/body verification:

| Route | Behavior |
| --- | --- |
| `GET /api/dashboard` | Books, contributions and permitted history. Workspace administrators can see all books and tasks |
| `POST /api/submissions` | Multipart intake with direct editorial changes for book owners and workspace administrators |
| `POST /api/dashboard/review` | Owners and workspace administrators decide proposals and individual annotations |
| `POST /api/dashboard/editions` | Owners, workspace administrators and approved contributors can request an edition. The requester pays the configured cost |
| `POST /api/dashboard/access` | Owners and workspace administrators grant or remove collaborator access |
| `POST /api/dashboard/cancel` | Owners, workspace administrators and edition requesters can cancel queued work or request a stop |
| `GET /api/dashboard/files/:submissionId/:index` | Authorized private document download |

Approving corrections only retains them for a future edition. It never spends points or queues generation. Explicit edition and fork requests capture the configured cost and debit the requester through UserPersisto before becoming claimable. ScriptaHub creates tasks; existing Cron jobs invoke RoboTeam workflows. ScriptaHub stages the catalogue update after independent validation and the scheduled RoboTeam publisher pushes the commit.

## Verification and activation

Run `npm test` in `scriptahubAgent`. Tests use isolated SQLite databases and multiple synthetic identities to exercise creation, imported ownership, collaborator access, proposal approval/rejection, stale revisions, duplicate decisions, private downloads, cancellation and persistence. Provider tests check the installation-owner metadata without granting the reader administrative capabilities.

Activate both updated UserPersisto and ScriptaHub runtimes; restart UserPersisto before ScriptaHub. No persistent data deletion is required. Browser SSO, visual layout and real RoboTeam execution are separate verification gates; the service protocol and configured workflow must be activated before real execution is tested.

## Service execution through Ploinky

The standard AgentServer exposes these task lifecycle operations as `internal` MCP tools: `scriptahub_task_claim`, `scriptahub_task_status`, `scriptahub_task_document_read`, `scriptahub_task_moderate`, and `scriptahub_task_finish`. AgentServer verifies secure-wire grants; the tool wrapper additionally requires an agent actor/caller/subject match, the expected tool, no browser/delegated user, and an identity listed in `SCRIPTA_EXECUTOR_AGENT_IDS`. The manifest configures `agent:AchillesIDE/roboTeamAgent` by default; installations can explicitly replace the comma-separated canonical identities. Empty or invalid configuration fails closed. No administrator email/password, shared ScriptaHub signing key, private data mount or direct SQLite access is given to robots.

Claim accepts `runId` and optional `taskId`. In one immediate transaction it selects the oldest accepted, queued manuscript and persists `task_executions`, bound to source agent and run ID. The same agent/run recovers the same execution; a terminal execution must not be reprocessed. Other task kinds are left untouched. No eligible task returns `task:null`. Running work is never reclaimed automatically after a crash: an interrupted run needs operator review so a completed push is not silently repeated.

Claim returns form values, identities, original filenames, document indexes and SHA-256 values, never private source paths. The tool also returns the current configured catalogue URLs as task.repositories, loaded and validated before claiming. An empty configured list prevents claiming. For the manuscript workflow, the configured list is the operator-authorized set of publication candidates: the workflow compares the main document and requirements with the collections, resolves the chosen Git repository/branch/content root from real metadata and references, and uses the scriptahub-tasks choose operation to randomly select one of multiple matching candidates without clarification. The selection is preserved across retries; it does not create Git credentials or authorize an unrelated remote. No fixed publication repository or branch is required in the form. Document reads require the owning executor and a running execution, verify the signed intake record against the approved change, reject links and hash mismatches, and return base64 chunks of at most 196608 bytes. The caller assembles and verifies the complete file before use.

The executor's finish operation accepts failed or cancelled, with bounded result/error text. It cannot mark work completed. ScriptaHub completes the task only after confirming the commit pushed by the robot. A cancellation prevents a new push, but cannot undo an accepted remote commit. A publication with an uncertain outcome must be reconciled before terminal failure or cancellation. Exact repeated finish requests return the saved result; conflicting terminal writes fail.

## Robot publication

Set the Git author name and email on the robots that submit books. Select a robot with GitHub write access for the `publish-books` workflow in the RoboTeam Cron tab. Schedule it separately from `add-books` and `edit-book`. The workspace must expose the same `content-repositories` directory to ScriptaHub for writes and to the publisher robot for reads. The existing RoboWork read-only workspace view supports this separation.

The create and edit workflows send the independently validated inventory and exact package files through the existing publication tools. ScriptaHub verifies file hashes, book identity, source manuscript, allowed paths, edition history and catalogue schema. It adds the ready request to the durable publication queue and attempts to prepare the local commit.

Each configured content repository has a persistent Git object store beneath `content-repositories/<owner>/<repository>`. Pending commits are accessible at `refs/scriptahub/publications/<executionId>`. ScriptaHub holds a filesystem lock for the clone when composing the next catalogue, staging files or preparing a commit. If the cron robot is pushing, new requests can enter the queue immediately and wait for the same lock. The Git objects and refs persist across runs.

The cron robot prepares any remaining queued commits, pushes each authorized commit with its credential helper and asks ScriptaHub to check the destination branch. Pushes use the same clone lock as staging. Other commits on the destination branch can require restaging the affected package over a newer baseline. A conflict with the specific book or its resources is recorded for that request. A lost push response is reconciled by checking the exact commit before retrying. ScriptaHub marks the request complete and refreshes the catalogue after confirmation.

## Points and approval cycles

The points feature uses the current account, reservation and approval-cycle schema.

Dashboard → Administration → Settings configures initial credits, contribution rewards, processing costs, and reward expiry and reminders. Initial credits default to zero and apply once on first use of ScriptaHub. Changes to the initial amount apply to new ScriptaHub users. UserPersisto owns the credit balance and ledger. Dashboard → Credits shows the balance, expiring credits, and history. Workspace administrators can look up an account in Administration → Users and grant additional credits with an audited reason.

In the ordinary workflow, new manuscripts and book proposals queue after admission. Requests that pass securityFirewall proceed automatically. An attachment is optional for a description-based book proposal. After RoboTeam generation and independent final validation, the workflow robot decides publication readiness; no administrator approval is required before push. Administrators can also inspect and review correction sets for every book in the workspace. Book owners also review corrections. Approval alone never credits correction points. After confirmed publication, each contributor receives one correction reward per book revision, regardless of how many approved sets were included. Only the immutable requests captured in that edition task qualify; later approvals wait for the next edition. The correction reward and validity are captured from Settings when the edition is requested and retained on retry. A failed or unconfirmed publication pays nothing. Reward requests are durably keyed by contributor, book and published revision, so retries and lost UserPersisto responses cannot duplicate awards. A new-book reward is credited after its approved processing completes and publication is confirmed. Equivalent contributions from the same author share a request. Reviews and retries are tied to the current attempt. The edition and fork costs are fixed at confirmation. A funded task is available to the existing RoboTeam schedule only after UserPersisto confirms the debit. A fork pins the source edition content at submission and publishes its source attribution with the derived book.

On failure or cancellation, a managed task stays blocked until processing and any in-flight publication have been resolved. ScriptaHub then reverses the confirmed debit, restores the request and records a dashboard notice and an EmailAgent notification in the same local transaction. A retry is a new attempt on the same request, with a different task ID. A delayed result from an older execution cannot advance the new attempt. Failed email delivery is retried independently. A rejected editorial review is a final decision for that version.

Deploy the updated Router, UserPersisto and ScriptaHub together. ScriptaHub declares UserPersisto in its manifest and sends a stable reference, amount and reason to UserPersisto's `credits_apply` tool. ScriptaHub beta accepts no payments. Users are directed to a platform administrator for additional credits.




## Publication and paid editions

The workflow robot decides when a validated edition is ready to publish. ScriptaHub verifies the package, configured content repository, pinned remote baseline and edition history. ScriptaHub updates collection.json and prepares the local commit. The scheduled robot pushes it and ScriptaHub confirms publication. No human publication approval is required. New books and forks use a configured repository selected by the flow; revised editions retain their existing repository.

Animation suggestions, including improvements to existing animations, use the cost in Administration → Settings. The requester sees the amount before submitting. The credit cycle confirms the debit before review, supports retry after an insufficient balance, and refunds a rejected suggestion. The requester can follow its status in Changes.

An authenticated user with access to a book can explicitly request a paid new edition, independently of correction approval. The requester pays the configured cost; accepting corrections never debits the book owner. Without pending corrections, the task snapshots an explicit revision request. Such a synthetic request does not earn a correction reward. Generation/publication failures retain the blocking restoration/refund/notification cycle before retry is enabled. Initial book retries queue directly.


## Processing input reuse

The final verified manifest chunk acknowledges availableFiles as manifest indexes whose complete bytes are already present in the job workspace. Clients upload only missing files and still verify their immutable local snapshot. This supports retry without resending complete inputs. On successful artifact release, the service can retain verified copies in its private processing-inputs directory, scoped to the exact executor and execution. Workers receive independent copies rather than links to cached data. The cache is bounded to 64 MiB globally, included in processing quota checks, revalidated on startup and reuse, and evicted by age, quota pressure or task completion. Cache failures fall back to normal upload; failed/incomplete job evidence keeps the existing retention and release behavior. Bare runtime doctor commands do not snapshot or transmit task files.


## Book scope throughout processing and publication

Each RoboTeam item handles only its claimed book and, for a fork, its explicitly pinned source. Repository selection reads catalogue metadata, not the contents of other books. Publication packages are sparse: current-book files, its referenced assets and the required catalogue update. Other catalogue entries remain unchanged. A robot-side Git checkout is not required; the helper verifies the remote baseline directly. ScriptaHub Git publication materializes only validated package paths and preserves unrelated indexed files.

The processing helper excludes package/ unless a command addresses the specific current book. Book metadata must match the claim; one book binding is retained for subsequent status/report commands. Only referenced shared assets are added transitively. Unrelated books, global catalogue data, unreferenced assets and Git internals are not processing inputs. The same boundary applies to every result entry. Pending snapshots outside that scope are rejected; the helper does not migrate, cancel or replace previous-version jobs automatically. Invalid validate-book correction/source-override combinations are rejected before admission rather than repeating an expensive failing transfer.


## HTML-first generation

Description/instruction proposals and HTML forks produce complete HTML books without HTML→DOCX→PDF conversion. For description-based proposals, the PDF step prints each published language directly from its staged HTML and registers the download in the catalogue. The native standalone/imported-reader comparison is used with a preserved authored HTML reference and strict zero-new/zero-existing finding acceptance; candidate hashes must match the final package. The final generated-book audit records scope html_layout_integrity, nativeScope edition_layout_regression and existingFindings=0. A supplied PDF manuscript remains the source of PDF fidelity checks. Existing generated intermediary files from earlier attempts stay private and do not become new-job inputs or publication requirements.


### Book cover preferences

New books without a proposed title use a short excerpt from the brief or a label from the manuscript filename in the dashboard. Long excerpts end at a word boundary when possible. When that label is already in use by an unpublished book, ScriptaHub numbers the new label. The publication workflow receives the original submission fields, and dashboard listings use the published catalogue title when it becomes available.

The Create form includes optional multi-select style, color and composition presets (with custom entries), plus a free cover description. Empty selections use automatic art direction based on the actual title, subject, audience and book instructions. The values are stored in the authenticated contribution and passed unchanged to its task. Cover preferences remain separate from content instructions. The new-book flow creates original portrait SVG artwork during packaging, maps the cover and thumbnail to the same local resource, and includes it in the immutable publication inventory. A submitted cover-generation request requires artwork for every published language before push. The flow records its visual brief privately and checks the final cover during independent validation. It uses the current robot model to author vector artwork; no external raster-image provider is configured by this feature.


### Personal points and user administration

The personal Credits tab shows the signed-in user's balance and ledger. Administration contains Settings, Users, Tasks, and Editorial review. Users lists accounts in pages of 25, searches by name or email, and opens account details from a keyboard-accessible list item. Details contain account identity, roles, join date, balance, ledger, and the idempotent credit-award form. Both administrative endpoints enforce administrator access on the server. Tasks lists workspace processing jobs, and Editorial review shows editorial requests across the workspace. My books (All books for administrators) groups book-related editorial requests and the edition action in each book card. A user who contributed to another book can see their request in that book's card. Library feedback has its own section because it belongs to the library. Direct links use `?tab=admin&section=users` (or `settings`, `tasks`, `reviews`). Existing `?tab=users` and `?tab=tasks` links open the corresponding administration subtab.


### Credits during beta

The personal Credits tab shows the balance and ledger and explains how to request additional credits. Requests that need more credits show the shortfall and the same instruction. The deployment runs in beta by default with `SCRIPTA_IS_BETA_VERSION=true`. Only the explicit value `false` selects standard mode. The dashboard receives the release mode from the server. Beta mode hides pricing and checkout and denies requests to those endpoints. Standard mode uses the existing UserPersisto price, Stripe Checkout, and payment status checks.

Administration → Settings contains the initial allocation, contribution rewards, processing costs, and expiration settings in one form with Save and Reset. Reset restores the last saved values locally.

The initial allocation uses the amount set when a verified user is first registered by ScriptaHub. A pending grant retains that amount and the same UserPersisto operation reference until confirmation. Session and dashboard reads stay available while the grant is retried. Initial credits and manual awards do not expire.

#### Deployments that enable purchases

Administration → Settings includes a price and currency per credit alongside the credit rules. UserPersisto owns the saved price, Stripe credentials, and signed webhook configuration. The Credits tab accepts a quantity, displays the total, and opens Stripe Checkout. The server checks the checkout return route and UserPersisto verifies session ownership and settlement before crediting the balance. Pending sessions are checked until they reach a terminal state.

For local Stripe testing, use the same Stripe account and sandbox for the UserPersisto keys and webhook listener. Use the signing secret for that listener. Existing transactions retain their original amount and currency and can be reconciled through UserPersisto.

### Independent books in a batch

Schedule workflow `add-books` (plural). It invokes `create-book` once for each reserved request, with `continueOnChildFailure:true` on its creator. Failed or terminated children retain their error and return to per-book reconciliation. A safe failure is finalized through the ordinary executor finish path. If processing or publication prevents finalization, `batch-defer` durably marks the exact active execution through the existing batch-settle service operation; it does not release the reservation or authorize a retry. `batch-next` skips deferred items and continues the other requests. Closing traversal with `retainActive:true` preserves running/stop_requested reservations. A subsequent batch can reserve new queued requests without stealing deferred work. Recovery uses the original execution and artifact directory. Manual operator pauses are still honored; shared service outages are reported as infrastructure failures. Deploy the task helper, ScriptaHub service and updated RoboTeam runtime together; update existing cron jobs from `add-book` to `add-books`. Existing captured run graphs are unchanged.

### Publication with incomplete requested translations

A validated source edition may publish even when requested translations fail. The immutable final validation includes `translationOutcome` with sourceLanguage, requestedLanguages, publishedLanguages and omitted language/reason entries. ScriptaHub validates complete accounting, requires the source among published languages and checks that the reported published languages match the current book's actual packaged editions. The package never includes incomplete target editions. After confirmed push, task state is completed for the published package and task.result explicitly warns about partial completion and omitted languages. The owner receives a completion warning through EmailAgent, including when a contribution reward is pending. No target failure is silently called a successful translation; existing strict acceptance checks for the source/included editions remain mandatory.

Schema 1 publication packages validate their keyword catalogue before upload through `verify-package` and again in the publisher. Preparation preserves other book entries, aligns the current book’s stable `keywordIds` with each supported catalogue language and rebuilds the global index from catalogue metadata using the task skill’s `combineCollections` implementation. A missing or invalid global index, missing IDs, missing labels and stale membership counts are validation errors with an explicit message. The index supplies search suggestions, subject filtering and keyword-cloud weights. This check does not read other books’ content or require translated book editions. The service and portable task skill each ship their keyword module within their own deployment boundary. A regression check requires these two modules to remain byte-identical. Service startup never imports task helper code from an older runtime image.

Legacy HTTP catalogues use the agent’s book landing page at their existing `editions.<language>.book` URLs when full or short reading resources are declared. A URL used as full or short reading content in any edition always serves the original resource, including when it also names a book landing page. This prevents the reader from receiving the generated landing page instead of the manuscript. The page provides reading links, optional PDF download and book tools from catalogue metadata. Full HTML, summaries, artwork and other legacy resources continue to use their original paths. Books declaring only a standalone landing page retain their existing remote page. Existing snapshots obtain the metadata from their own collection.json and need no migration.


## Parallel processing isolation

Editorial and translation commands use job-specific snapshots: the selected job subtree, its declared source/output and referenced assets. Explicit job/output paths keep the four editorial resources and each translation language/resource separate. Native calls remain serialized by the coordinator and execution lock; semantic workers may write sibling jobs while one native command runs. The addressed job/output and shared source resources stay frozen until that command merges. Returned sibling paths are rejected, and same-job/source conflicts retain the existing blocking journal. The selection is durable across retries and native job-directory cleanup. Previous broad pending snapshots are preserved for explicit reconciliation, never automatically migrated.


## Batch contracts before generation

Editorial and translation workers receive an exact batch-specific contract from the selected native skill before generating JSON. The contract carries only the current batch IDs and the selected skill's enums/schema. The coordinator submits candidate JSON through submit-batch, which validates it before atomic persistence, preserves rejected/accepted existing results, and reports actionable errors. Source and batch digests bind admission to the inspected inputs. General file patching is no longer the prescribed way to write or repair batch results; existing final validation remains mandatory. Both new commands retain the job-specific remote snapshot/merge boundary.


## Shared batch module

The four editorial skills and translate-html import one physical module at skills/scriptahub-tasks/shared/batch-io.mjs. Their descriptors declare the sibling dependency and their adapters retain skill-specific schemas. Image preparation verifies the declared shared sources; installed runtime receipts and robot-side admission both include those sources in the dependent skill fingerprints. Shared code is not regenerated into skill folders. Bundle the common directory once with exported dependent skills.


## Starting and continuing a reserved batch

A saved open batch may contain only cancelled/completed/failed items after an interrupted workflow. On a new batch-start, the task helper closes such an exhausted batch through the strict service API and then reserves the current eligible queue without wasting an empty run. Empty old batches are handled the same way. Active, stop-requested, queued and uncertain-publication reservations remain bound to their existing batch; a lost/refused close reply retains the local identity for recovery. Existing evidence is not deleted or regenerated.

Both add-books and edit-book enter through select-task once and continue through select-next-task. Item-result edges cannot return to the startup selector. Continuation calls only batch-next, so requests arriving during processing wait for the next parent execution. Existing captured workflow graphs are not rewritten; use the updated definitions for new executions.

## Native child-workflow admission

The batch selectors confirm that their child workflow is runnable before reserving or claiming. Add books uses `create-book`; Edit book uses `edit-edition`. Both workflow types isolate per-item failures and continue after terminal confirmation or durable deferral. A pending registered publication is reconciled using its service execution ID, including when no local handoff is present. Workflow routing tests enforce RoboTeam’s 16,000-character limit per task prompt.

### Content moderation

The intake reader accepts established firewall decisions for the exact submitted fields and attachments. A missing or inconsistent verdict, an unknown reason, or an unfinished check leaves the request in quarantine. The dashboard shows **Security check on hold**. This is separate from editorial review. The author keeps the original submission, no task or charge is created, and other requests can advance. The next inspected run asks for the result again. Disabling checks does not clear an existing hold. A scanner outage or persistent version mismatch may need an operator to restore service.

Administrators can approve or reject only the review currently displayed. Both actions send the review ID and verify the signed submission and attachment hashes again. Stale forms must be refreshed. Older reviews without this binding are reassessed on the next inspected run. The private dashboard database stores one decision per review in `intake_reviews`, including submission ID, reviewer, decision and time. The next run can finish applying that decision after an interruption. Optional observation data does not contribute to any verdict or appear on the dashboard.

securityFirewallAgent checks submitted forms, manuscripts and uploaded covers in quarantine. Technically valid submissions with uncertain content go to **Administration → Ethics & safety**. Administrators can read the flagged text and view rendered attachment previews while the original files remain in quarantine. The Create book and Edit edition workflows use the admitted request without a second moderation phase. See the [content policy for generation](skills/scriptahub-tasks/SKILL.md#content-policy-for-generation).

## Notifications

The signed-in header shows unread notifications and their count. Opening a notification removes it from the list and opens its destination. Visiting that same destination directly clears the notifications linked to it for that account. Book-specific notifications are cleared when the matching book is shown. The inbox records contribution receipts, publication and processing outcomes, collaborator access and applicable credit events.

ScriptaHub publishes durable dashboard activity to `AchillesIDE/notificationAgent` through its Ploinky client. The submission or publication transaction also writes the local activity outbox entry. The application retries publication with the same event key if the agent is unavailable. Existing transactional emails still use emailAgent.

Browser alerts are optional on each browser. The browser requests permission when the user selects **Enable alerts on this browser**. The service worker shows a generic alert, with account details available only from the authenticated inbox. The header offers deactivation for the current browser.

### Versioned firewall decisions

Version 1 remains the default. Operators testing version 2 supply the same trusted mandatory analysis digest in `SECURITY_FIREWALL_ANALYSIS_ID` on ScriptaHub and the firewall. The service checks the scanner policy, source roles, order, owner and exact input and result before using a decision. A request that has entered version 2 stays on hold if the pin disappears, inspection is disabled or the scanner disagrees. Refresh the review after a change. Optional text observations never authorize or reject a submission.

### Isolated proposal draft pilot

This pilot is off by default. Use synthetic submissions and test credits only. The normal funding rules apply and the pilot ends before publication or financial settlement. The service reads a private, regular `0600` file at `$SCRIPTA_DATA_DIR/server-state/document-reader.json` (normally under `/data`). It contains `version` 1, `policyId`, `graphDigest`, the controller's public Ed25519 PEM in `controllerKey`, a separate base64 32-byte library key in `channelKey` and an explicit `submissionIds` array matching RoboTeam. Keep these files outside user, workspace and robot mounts. The controller private key stays in RoboTeam.

Reserve an ID before a fresh submission. Only an automatically passed, signed `book-proposal` with the same text fields, no files, annotations or reused source and a manifest of at most 64 KiB qualifies. Approval by a reviewer and disabling inspection do not qualify. If an inspected proposal requires manual review or is ineligible for the pilot, the administrator can reject it so the author can submit a new request with a fresh ID. Approval is unavailable. The original reservation remains in place even if the configuration is later removed. The dashboard records enrollment in the same transaction as the change and task. Existing ordinary work is never converted. Legacy batch selection, claims, execution access and publication recovery exclude enrolled tasks.

ScriptaHub prepares files in private quarantine and rechecks the signed record, attachment hashes, eligibility and scanner policy before promoting the files during the submission transaction. If interrupted, the next intake checks the inbox against the signed request and database. It preserves committed or conflicting material and removes verified uncommitted copies before reassessment.

The controller can claim the approved assignment, read its fields, save a private draft and revoke the assignment through `scriptahub_document_operation`. A completed draft leaves the ordinary task queued and excluded. An interrupted controller can retry the same assignment. After a lost acknowledgement the committed private draft completes the original run. A replacement generation requires version 2 revocation receipts from both services and confirmation that no draft was stored. The internal `enqueueOnly` operation validates one ordinary execution and records its queue entry without running Git or processing other entries. It grants no publishing authority to the document reader.

### Private manuscript draft pilot

This pilot is off by default. Use synthetic submissions and test credits in isolated storage. Complete or revoke outstanding runs under their original settings before switching. Configure the three services as described above, using `manuscriptGraphDigest` from RoboTeam’s `server/document-action-scope.mjs` as `graphDigest` in each file. Select the same submission ID in RoboTeam and ScriptaHub before upload. The original proposal configuration cannot authorize a manuscript.

Submit a new manuscript with 1–8 PDF or DOCX files in reading order. Normal upload limits apply, with at most 16 KiB of serialized form fields. An optional trailing cover is included in the fingerprint and excluded from the text. Only a matching automatic firewall pass can enroll the submission. A signed administrator starts the run through RoboTeam’s `POST /api/roboflow/document-runs`. The resulting private editorial draft stays in ScriptaHub. The ordinary task stays excluded from automated processing, publication and settlement.

ScriptaHub runs Python and Poppler inside a networkless Bubblewrap process. It reads selectable text from every PDF page, up to 1,000 pages per file, and Word DOCX main-body paragraphs and tables. It does not perform OCR, interpret pictures or include separate Word headers, footers, comments or notes. A textless page, unsupported Word run such as a font-specific symbol, parser failure, 20-second extraction timeout or excess text pauses the run without generating a partial draft. The 2 MiB text limit includes document separators. Revocation removes the active extracted sections. A saved draft survives a lost acknowledgement.
