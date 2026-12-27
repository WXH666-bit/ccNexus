# Desktop Architecture

ccNexus is a desktop-only Electron application. The React/Vite code remains as
the renderer implementation, but it is loaded and controlled by Electron rather
than exposed as a standalone web product.

- `desktop/main.js` owns the Electron window and application lifecycle.
- During development, Electron loads `http://127.0.0.1:5000/chat` from the local
  Vite renderer server. Packaged builds load `dist/index.html`.
- `desktop/preload.cjs` exposes the narrow `window.ccNexusDesktop` IPC API. The
  renderer does not receive Node access and does not call HTTP endpoints.
- The preload API covers runtime information, project files, read-only local
  configuration, sessions, chat commands/events, process management, and native
  project-directory selection.
- `desktop/runtime/chatController.js` routes desktop turns to
  `desktop/agent/controller.js`, which owns pending approvals, abort signals
  and the workspace session. The desktop host selects Nexus at the IPC boundary.
- The legacy daemon source remains for compatibility tests. The package excludes
  the daemon and has no Claude Agent SDK dependency.
- `server/` contains shared Claude/session/protocol helpers needed by the
  desktop runtime. It is not a web server entry point.
- `electron-builder` packages the app through `desktop:pack` and `desktop:dist`.

## Nexus Agent

New chats use Nexus. The renderer assigns a turn ID before the
first chat IPC command, so Stop can cancel a request before its session ID has
arrived. Existing `nexus-<uuid>` sessions route to `desktop/agent/controller.js`
before any Claude provider lookup or daemon work. Older Claude chats remain
read-only and are never included in a Nexus request.

- `features.js` stores project switches in
  `~/.ccnexus/nexus/<workspace-id>/features.json`. All ten default to false.
  The main-frame IPC validates the workspace and boolean changes, then
  serializes atomic replacements. Missing settings require no writes. Damaged
  settings disable automation and require explicit reset before replacement.
  The controller takes one snapshot per turn, ignoring chat-supplied overrides.
  The snapshot cannot bypass approval, review, permission or workspace limits.
- `connection.js` encrypts a user-entered key through Electron safeStorage.
  The renderer can replace or remove the key and read the model and configured
  flag. Only the main process decrypts it.
- `completions.js` sends streaming requests to a fixed SenseNova endpoint.
  It assembles tool calls by index and requires a complete finish reason.
- `modelProxy.js` stores the manual switch and normalized proxy address in
  `~/.ccnexus/model-proxy.json`, independent of project settings and credentials.
  The main window reads and saves them through `desktop:nexus-model-proxy`.
  Connection resolution takes one snapshot per turn or enhancement request.
  Each model fetch receives an explicit direct or proxied Undici dispatcher.
  A route change lets previous streams finish. Failed proxy requests never
  fall back to direct access. The switch leaves OS settings, environment
  variables, Electron sessions and other requests alone.
- `loop.js` owns model continuations, tool observations and turn limits. Each
  request gets a usage record when the provider reports usage. The latest
  request alone supplies context usage. Claude pricing does not apply.
- `context.js` budgets prior turns by projected UTF-8 text size (96 KiB),
  image count (4) and encoded image size (12 MiB). By default the newest
  complete turns that fit are sent with the current input. A local notice
  reports any omissions. Earlier summaries stay out of the prompt. With
  automatic summaries enabled, crossing a limit triggers at most one
  tool-free summary call per turn. The newest complete turns
  that fit half the budgets stay in the prompt, along with the full current
  input. Older images become placeholders. Transcripts above 96 KiB use
  marked excerpts. The active tool loop has a separate 96 KiB output budget
  that preserves call IDs and response order. These limits are independent
  of the token counts shown by `/context`, which deduplicates reported usage
  by request ID and includes summary requests in the session total.
- `tools.js` validates arguments and dispatches tools. `workspace.js` enforces
  path and text-file rules shared by edits, commands and Git previews. Write
  creates new files exclusively. Edit requires a unique match. Plan mode
  exposes read tools. Automatic task lists separately enable `update_plan`
  for the coordinator. A valid plan has 1–12 steps with at
  most one active step. It lives in the conversation and grants no permissions.
- `terminal.js` runs one JavaScript file directly, as a syntax check or via
  the in-process Node test runner. Each run needs approval, including in edit
  mode. The entry point and up to 24 extra read-only files are checked again
  after approval. The [Node permission model](https://nodejs.org/download/docs/latest-v24.x/api/permissions.html)
  limits accidental access by trusted code. It provides no hostile-code or
  network isolation. No shell is invoked. Tool output streams by turn and
  tool ID, with the last 24,000 characters retained. Stop, timeout (default 45
  seconds, range 1–120) or over 512 KiB of output terminates the process.
- `git.js` supplies `GitStatus`, `GitDiff` and the local `/changes` dialog.
  The dialog never contacts a model. A regular repository root and Git on
  PATH are required. External clean/process filters, linked worktrees and
  conflicted previews are unsupported. Status uses no optional locks. A
  single-file preview compares exact blobs or validated worktree text using
  the local diff library. The dialog shows up to 500 entries. Undo uses the
  session's existing file history and never writes the Git index.
- `sessions.js` stores workspace-scoped JSONL in `~/.ccnexus/nexus/`. Tool
  records hold the replacement offset and resulting file digest for conflict
  detection and undo. The next turn sends prior answers and tool summaries,
  leaving out stale file observations and private provider reasoning.
  Summary cards record the last covered message ID and the prefix length.
  Undo invalidates cards covering the reverted edit. When unfinished work
  indexing is enabled, the session header records pending steps at each
  assistant save. It covers the latest successful plan
  and the most recent unresolved batch, superseding earlier retry attempts.
  The memory dialog lists these headers without starting a model request.
  Earlier sessions acquire the index on their next assistant save.
- `memory.js` manages up to 200 entries per workspace in `memories.json`.
  The main process checks the workspace ID and entry version and serializes
  writes through atomic replacements. Enabled pinned notes in `memory.json`
  remain part of the system prompt. With automatic recall enabled, each
  turn takes one library snapshot.
  Local matching splits identifiers and compares adjacent Han characters,
  prioritizing titles. Each agent gets up to three entries totaling at most
  2,400 characters of titles and text. The coordinator uses the current prompt
  or retry assignments. Workers search only team entries for their own task.
  When the coordinator receives a coordinator-only entry, the host switches
  that turn to solo mode and rejects delegation. Explicit team, goal and retry
  requests exclude these entries before ranking, including for the coordinator.
  Matching text goes into the current model input. Reference metadata in the
  conversation holds IDs and versions. The usage view resolves titles only
  on an exact version match. Quoted information in model replies or task
  descriptions remains in normal conversation history.

## Reviewed learning

When self-improvement is enabled, `evolution.js` records check results in
execution order. Success and failure switches separately gate the corresponding
decision tool fields and the local proposals. Existing drafts remain available
after disabling the feature. Execution order matters because
the team block appears before the edits that it publishes. A later edit
invalidates earlier passing checks. The final assistant save can generate a
local draft from observable results and an optional structured reflection on
`finish_goal` or `pause_goal`. No separate inference request runs. The local
template uses file paths and command names and leaves out raw output, source
text and the conversation. Model suggestions require human review.

The session header stores pending drafts and optional reference counts.
Counting requires automatic recall and is independent of self-improvement.
Normal session lists omit both. The memory overview reads workspace headers and
counts a version once per turn across all agents, excluding reused reports.
The main-frame review IPC checks workspace, source session and assistant
identity inside the session write queue. Undo invalidates pending drafts.
Approval creates a local, coordinator or team memory through the existing
atomic library writer. Reusing the answer ID as the approved card ID prevents
a duplicate approval if saving the session header fails. Approved workflows
enter the same bounded reference channel as project knowledge. They cannot
change the tool set, approval policy or goal acceptance criteria.

## Autonomous goals

`/goal` enters `desktop/agent/goal.js` after the usual workspace, connection,
history and memory checks. The coordinator has only decision tools. The host
validates a single decision per response. The first batch sets the acceptance
criteria and deliverable (analysis, test, change or tested change). Later
batches must explain the revision, cover unresolved roles and retain that
deliverable. The controller permits three batches, six workers in total and
one correction of an invalid decision. A final decision either summarizes
completion or reports a pause. Each coordinator request is recorded as
`planner` in the existing per-request usage log.

All assignments pass through the same DAG validator and role-specific worker
tools as ordinary teams. The host forces private drafts and adds dependencies
from testers to developers. An independent review runs after the other tasks
in an editing batch. Its `submit_review` tool can pass only after a successful
Read or unstaged GitDiff for every path merged in this turn. The reviewer
receives published edit offsets, bounded replacement text and excerpts from
up to twelve recent commands. These observations support review outside Git.
The command excerpts are transient. A subsequent edit invalidates previously
passed commands. The coordinator cannot finish while an original command,
required role, review or deliverable is outstanding.

The team block carries the goal round and phase. Matching `goal_delta` and
`agents_delta` events update the existing task panel and workbench. Checkpoints
store active goals as paused. Completed revisions stay visible for inspection.
Goal batches are excluded from ordinary team retry so old decisions cannot
replay a previous proposal. Opening history never resumes execution.

## Delegation

`team.js` implements `delegate_tasks`. Ordinary turns run solo unless automatic
delegation is enabled. `/team` requests a batch first and `/solo` disables
delegation. Explicit goals and team retries also work independently of this setting.
The controller checks roles, limits and dependency cycles before starting a
batch. A task's optional `dependsOn` array uses one-based positions within
the batch. A task can start once all its direct prerequisites succeed.
Up to three ready readers can run together. A group of private developers,
a direct editor or a tester waits for readers to finish. Failed or cancelled
tasks block their descendants. Unrelated assignments can finish. The
coordinator then summarizes without tools. Denying approval stops the turn.

Only the parent supplies task descriptions. Workers receive their own
tool set, assignment, enabled pinned note, relevant team entries and direct prerequisite reports.
Their reports return in assignment order. Each worker's tool log stays in the parent JSONL under
`agentRuns`. Successful writes publish ordinary parent edit blocks and share
the same conflict checks and undo history. Live status uses `agents_delta`
with a matching tool-use ID. Detailed history is selected by session, batch
and agent IDs, including after restart. Worker usage is recorded once per
request and does not replace the parent's latest context measurement.

The main process resolves the connection once per turn. Optional `roleModels`
in ccNexus's `sensenova.json` select a model ID per specialist. Unspecified
roles use the coordinator model. Neither the credentials nor the endpoint
can be changed by a tool call. Each recorded request keeps its model ID.
The context dialog groups deduplicated usage by that ID, using the parent
message's model for older single-model records.

The controller checkpoints the same assistant message when a batch starts,
when a worker finishes and after each successful worker edit. On disk,
unfinished workers appear stopped until the next checkpoint. No work starts
on history load. The retry button supplies the batch ID. The standalone
`/retry-team` command selects the latest unfinished attempt. The host looks
up the original assignments in the current session, checks the current
permission mode and refuses superseded or undone attempts. A new attempt
records `retryOf`. Completed assignments keep their original history IDs and
generate no new requests. Interrupted developers receive their previously
edited paths and must request approval again. With busy worker retries enabled,
a worker may retry one rejected HTTP request within its eight-call limit.
Partial streams are never replayed.

## Independent drafts and the team workbench

`/team` always isolates developer file edits. On ordinary turns the coordinator
can request `parallelEdits` in `delegate_tasks`. A retry retains the original
isolation setting. Up to three ready developers share a review step. Each
`AgentDraft` remembers the original contents of files it reads and overlays
its own edits on Read, Glob and Grep. Git tools inspect the base workspace.
No branch, worktree or copy of the project is created.

The team workbench draws the dependency graph from the live or persisted
batch. Tool details use the session, batch and agent identifiers from the
selected node. A `MergeDrafts` request uses the existing permission channel.
The renderer returns only selected agent IDs. The host checks the session,
turn and approval ID, rejects overlapping file and directory paths and
checks every original in a selected proposal again before writing. Writes
commit one file at a time. Each successful file publishes the original
tool IDs and undo records. If a later write fails, earlier files remain
visible and reversible. Unapproved draft contents stay out of session storage.

The Nexus test suite uses synthetic workspaces and a deterministic model transport.

All renderer capabilities go through preload IPC. There is no browser fallback,
Express broker, WebSocket broker, or standalone web runtime.
