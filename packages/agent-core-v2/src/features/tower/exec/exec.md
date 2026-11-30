Run a JavaScript orchestration script in the Tower sandbox (main agent, Tower mode only). This is the ONLY tower tool: all planning, spawning, inbox routing, review, rebase, merge, and teardown go through the `tower.*` API below. Write `async` code with top-level `await` to batch operations, filter data, and control flow in one step. Intermediate results stay in the sandbox: ONLY `console.log(...)` output and the optional `return` value enter your context.

## Rules

- No file system, `process`, `require`, `fetch`, `eval`, or timers other than the provided `sleep(ms)`.
- Budget: at most 64 `tower.*` calls per run, up to 500 stdout lines / 12,000 chars, 60s wall-clock by default (`timeout_ms` up to 120s). The timeout covers synchronous execution and waits on `tower.*` calls; a busy loop that yields without awaiting `tower.*` or `sleep` cannot be preempted, so keep loops bounded or await between iterations.
- Un-awaited `tower.*` calls are still drained before the script completes, but always `await` them when you need their result or error.
- Actions run the real tower operations internally: merge gates, review bindings, scope checks, concurrency budget, branch leases, and the active permission mode all still apply. Never use a script to bypass human acceptance or infer approval.
- Action methods resolve to `{ ok, output, fields, detached? }` (they do not throw on operational refusals — check `ok`/`output`). Read failures, invalid arguments, and budget/timeout errors throw.

## Read API (structured data, no ack side effects)

- `await tower.status()` → `{ initialized, stateLost?, active, state: { base, mode, missions, roster, recoveredAt? }, caller, gate, inbox: { count }, concurrency, recentActivity }`.
- `await tower.missions()` → `{ base, mode, caller, recoveredAt?, missions, roster }`.
- `await tower.gate({ mission_id? })` → one gate or all open-mission gates: `{ missionId, branch, ready, noop, blocks: [{ reason, message }], selectedReview?, reviewBinding? }`.
- `await tower.inbox.list({ limit?, include_read? })` → message array `{ messageId, file, from, to, subject, body, sentAt, scope?, action? }`. Peeks WITHOUT marking read.
- `await tower.inbox.ack({ message_ids })` → `{ remaining }`. Marks handled message IDs read.

## Action API

- `tower.init({ base? })` — initialize or re-anchor the workspace onto a LOCAL branch (no `origin/*` or tags).
- `tower.plan({ missions: [{ title, scope: string[], tasks?: string[], context?: string, deps?: string[], kind?: "build" | "survey" | "artifact" }] })`
  - `title`: printable ASCII English, includes a unique identifier word; becomes the branch/worktree slug.
  - `scope`: picomatch globs the mission may touch; disjoint scopes run in parallel, overlapping build/artifact scopes auto-add a merge dependency.
  - `context`: the user's own key sentences verbatim (include `kimi-file://` attachment refs).
  - `kind`: `"build"` (default, needs independent review), `"survey"` (read-only, zero-diff, no review), `"artifact"` (needs tower-recorded whole-tip acceptance instead of independent review).
- `tower.spawn({ name, kind: "worker" | "reviewer", mission_id?, review_target?, model?, instructions? })`
  - Workers require `mission_id`; reviewers require `review_target` (a branch). Names are unique, no surrounding whitespace.
  - Resolves immediately on detach with `{ detached: true, fields: { task: { agentId } } }`; the worker keeps running in the background and its completion wakes you.
  - Pass `model` only when the user explicitly requests one.
- `tower.review({ target, status: "clean" | "p1-Nitems" | "p2-Nitems", merge: "merge" | "fix-then-merge" | "hold", findings, checks?, decision, acceptance_tip? })`
  - Tower-submitted build review is break-glass only. For artifact acceptance, reviewer is `tower` and `acceptance_tip` must equal the latest completion tip.
- `tower.merge({ branch })` — runs the merge gate and merges into base.
- `tower.rebase({ mission })` — rebases a mission branch onto base while its worker is idle; conflict-free rebase preserves build review binding (never artifact acceptance).
- `tower.mission({ id, status?, note?, blocker?, clear_blockers?, task_done?, task_drop?, task_drop_reason?, scope? })` — no patch fields = read the mission file. `"abandoned"` and `scope` are tower-only; `"merged"` is set only by `tower.merge`.
- `tower.send({ to, subject, body, scope?, action?, consent_ref? })` — `to` is a roster name, `"tower"`, or `"all"`.
- `tower.finding({ type: "bug" | "improve" | "vuln" | "idea", title, severity?, summary, location?, details, suggested_fix })`.
- `tower.teardown({ force?, exclude?, dry_run? })` — removes worktrees after every mission is merged/abandoned; keeps branches and `.tower/comms/`; tower mode stays on.

## Examples

Plan and spawn every dependency-unblocked mission in one call:

```js
const planned = await tower.plan({ missions: [
  { title: 'M1 parser core', scope: ['src/parser/**'], tasks: ['implement', 'unit tests'] },
  { title: 'M2 cli wiring', scope: ['src/cli/**'], deps: ['M1'] },
] });
if (!planned.ok) throw new Error(planned.output);
const { missions } = await tower.missions();
const merged = new Set(missions.filter(m => m.status === 'merged').map(m => m.id));
const spawned = [];
for (const m of missions) {
  if (m.status !== 'planned') continue;
  if (!(m.deps ?? []).every(d => merged.has(d))) continue;
  const r = await tower.spawn({ name: `w-${m.id.toLowerCase()}`, kind: 'worker', mission_id: m.id });
  spawned.push({ id: m.id, ok: r.ok, agent: r.fields.task?.agentId });
}
console.log(spawned);
```

Triage inbox and acknowledge only handled items:

```js
const items = await tower.inbox.list({ limit: 30 });
const handled = [];
for (const m of items) {
  if (m.subject.startsWith('review-request')) {
    console.log(`review needed: ${m.from} ${m.subject}`);
    handled.push(m.messageId);
  }
}
if (handled.length) await tower.inbox.ack({ message_ids: handled });
```

Rebase stale branches, then merge every gate-ready branch:

```js
const results = [];
for (const g of await tower.gate()) {
  if (g.blocks.some(b => b.reason === 'stale-base' || b.reason === 'stale-tip')) {
    await tower.rebase({ mission: g.missionId });
  }
  const fresh = await tower.gate({ mission_id: g.missionId });
  if (!fresh.ready) { results.push({ mission: g.missionId, skipped: fresh.blocks.map(b => b.reason) }); continue; }
  const merged = await tower.merge({ branch: g.branch });
  results.push({ mission: g.missionId, ok: merged.ok });
}
console.log(results);
```
