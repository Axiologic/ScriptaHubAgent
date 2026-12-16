# ScriptaHubAgent: arhitectură și contract

## Sursa analizată

Shell-ul provine din [Axiologic/ScriptaHub](https://github.com/Axiologic/ScriptaHub), commit `445a2ceabc0a63835e5abd1b287289e85e3c56aa`. ScriptaHub servește pagini statice din `docs/`, catalogul `collection.js`, cititorul și cărțile la `books/<titlu>/bk-<id>/`. Formularul original termina în `mailto:` și păstra numai numele fișierelor selectate; nu încărca manuscrisul. Agentul păstrează rutele și aspectul, iar conținutul cărților vine prin HTTP din sursele publice configurate în `sources.json`, fără clone sau checkout Git. Structura unui repo de conținut este descrisă în [CONTENT-REPOSITORY.md](CONTENT-REPOSITORY.md).

Sincronizarea de la pornire, după publicare și la cererea administratorului citește `collection.json` și metadatele cărților noi sau modificate, folosind ETag pentru răspunsuri neschimbate, validează metadatele și activează atomic catalogul compus și `remote-books.json` din directorul privat al snapshotului. Paginile de prezentare și Animation sunt generate în agent, iar metadatele și istoricul sunt servite din `book.json`. Maparea `resources` trimite aliasurile la fișierele cu nume lizibile din directorul fiecărei cărți și la asseturile comune. SHA-256 rămâne în metadate pentru verificare. Fiecare rută `books/...` este mapată la sursa ei; serverul descarcă și transmite fișierul cerut fără să-l copieze în snapshot. Resursele relative rămân pe aceeași origine cu cititorul. HEAD și Range sunt transmise sursei. O eroare de catalog păstrează snapshotul anterior; o eroare a unui fișier cerut la lectură răspunde cu 404/502. Metadatele sunt validate la sincronizare, iar existența fișierelor se verifică la acces. Publisherul actualizează catalogul la schimbarea listei sau metadatelor; fișierele servite din ramuri mobile pot evolua independent de catalog.

## Dashboard and task ownership

The dashboard contract is [DASHBOARD.md](DASHBOARD.md). Router-signed identity and the delegated UserPersisto profile remain the authentication boundary. UserPersisto's recorded installation administrator owns imported catalogue books; the signed-in creator owns new books and forks. A role name or request payload never selects the owner.

Browser submissions save immutable signed provenance and private documents in `/data/inbox/<submissionId>/`. They then register a change transactionally in `/data/dashboard.sqlite`. The database, not the inbox, is the task queue and status authority. Identical retries recover the same change and task. Old inbox records are not automatically replayed.

Owner submissions create accepted changes and queued tasks. Other contributors create proposals without tasks. Only the book owner may accept or reject a proposal. Acceptance verifies its base revision and atomically records the decision, advances the accepted revision and creates a unique task. Accepted revision numbers are instruction history, not proof that a published edition was generated.

Catalogue books remain public through the existing source routes. Newly created books are private dashboard records until a future processing/publishing integration produces their editions. Collaborators may read that book's workspace and propose changes; only owners manage access, queued-task cancellation and cooperative stop requests. Download routes verify book access, signed provenance and document hashes.

Manual or Cron-driven RoboTeam workflows can use the internal Ploinky MCP task executor service to atomically reserve a fixed snapshot of accepted manuscripts or edit requests, then claim and process one reserved request at a time. The flow graph loops through its ordinary steps; RoboTeam has no ScriptaHub batch coordinator. ScriptaHub owns reservation exclusivity and durable results, and the local helper persists the batch identity and separate task artifact directories. New arrivals wait for another batch. Pause retains reservations; force termination requires explicit reconciliation and closure of the batch. Source service identities are allowlisted; browser administrator sessions and user delegation cannot call these operations. ScriptaHub retains exclusive access to SQLite and private intake files. Stop requests are cooperative and must be acknowledged by the owning execution. Claims and terminal reports are durable and idempotent; no crash automatically requeues an execution. No scheduler polls the inbox. EmailAgent still sends only receipt notifications, with its existing retry and duplicate-delivery limitations.

The add-books and edit-book parents delegate individual requests to create-book and edit-edition. Each child phase saves its artifacts and handoff, then awaits the task helper’s complete-phase operation before its final response. The helper atomically writes tasks/<taskId>/run-state/completed/<step>.json with the execution identity and handoff/output hashes. The phase passes this path and the handoff to its successor, which reads them before starting work. These are ScriptaHub task artifacts; RoboTeam advances through ordinary phase responses. The process-content response explicitly selects its translation edge from the saved decision.

SQLite uses foreign keys, WAL, a bounded busy timeout and immediate write transactions. The API and dashboard read the persisted state across restarts. Source catalogue snapshots, published assets and UserPersisto accounts remain outside this database.

## Isolated manuscript drafts

The [private draft pilot](DASHBOARD.md#private-manuscript-draft-pilot) reserves selected new manuscript uploads before normal intake. A matching automatic firewall pass allows enrollment. ScriptaHub verifies the original signed file list and reads document bytes through a fixed offline parser. It supplies ordered text sections to the authorized controller through encrypted service calls. Each section belongs to one assignment and generation. Revocation removes those sections. A saved editorial draft remains private. The ordinary task executor, batch operations and publisher do not process enrolled work.

## Manuscript publication boundary

The workflow submits an immutable, execution-bound package and independent validation through the ScriptaHub MCP tools. ScriptaHub verifies the scope and stages the approved Git tree against the authorized repository baseline. The robot constructs the commit with its Git identity and pushes using the RoboTeam credential helper. ScriptaHub verifies the commit matches the approved tree and parent before the push, confirms the remote commit, and then completes the task. SQLite retains upload chunks, commit identity and receipt for idempotent recovery. Network and Git operations run outside SQLite transactions.


## Processing runtime ownership

ScriptaHubAgent owns the skill sources and prepared runtime. RoboTeam selects the source skills and calls processing tools through its authenticated task callback. The helper snapshots the selected task directory, checks source fingerprints and merges verified results into that directory. ScriptaHub runs each job in an isolated workspace, with skills taken from a hash-verified snapshot of the deployed checkout and the image's installed dependencies bound read-only. It retains durable job state for retries. Publication credentials remain with the assigned RoboTeam robot.

The optional input cache reuses verified files from the same execution. If its directory is missing or its identity changes, ScriptaHub skips the cache and accepts uploads for missing inputs. Files already verified in the job workspace remain reusable on retry.

## Caching

The agent serves catalogue views from the active snapshot. Home receives the selected language's cloud and a batch of featured books. Listings and searches use cursors tied to the active snapshot, and restart when the snapshot changes. The reader receives only the selected book's metadata. Librarian recommendations reuse per-language indexes in a worker thread. Repository files are fetched when their published resource URL is requested. The active snapshot switches on synchronization after a publication or an explicit catalogue refresh.

Public HTML and catalogue views use `Cache-Control: no-cache`. Catalogue views and local CSS and JS support conditional revalidation. HTML points to content-hashed CSS and JS URLs, which the agent serves as immutable when the hash matches the current or previous snapshot. Retired hashes return HTTP 410. The Router can cache public page routes according to its configured policy. Catalogue views revalidate against the agent so an older edge response cannot hide a new snapshot. Authenticated answers, Librarian questions, audio and video, and errors use `no-store`.
