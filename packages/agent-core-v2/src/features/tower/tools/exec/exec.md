Run a JavaScript orchestration script inside a sandboxed Tower runtime (main agent only, Tower mode only). Write `async` code with top-level `await` against a typed `tower` API to batch operations, filter data, and control flow in one step. Intermediate tool results stay inside the sandbox: ONLY what you print with `console.log(...)` (and the script's optional `return` value) enters your context.

## Rules

- No file system, `process`, `require`, `fetch`, `eval`, or timers other than the provided `sleep(ms)`.
- Budget: at most 64 `tower.*` calls per run, up to 500 stdout lines, 60s wall-clock by default (`timeout_ms` up to 120s).
- Mutating actions delegate to the real Tower tools: merge gates, review bindings, concurrency budget, branch leases, and the active permission mode all still apply. Never use a script to bypass human acceptance or infer approval.
- Action methods return `{ ok, output, fields, detached? }` instead of throwing on tool-level failures, so you can branch and retry in code. Read failures and budget/timeout errors throw.

## API

### Read-only (returns plain structured data)

- `await tower.status()` → full snapshot: `{ initialized, active, state, caller, gate, inbox, concurrency, recentActivity }`.
- `await tower.missions()` → `{ base, mode, caller, missions, roster }`.
- `await tower.gate({ mission_id? })` → gate result for one mission, or all open missions: `{ ready, noop, blocks, selectedReview?, reviewBinding? }`.
- `await tower.inbox.list({ limit?, include_read? })` → message array WITHOUT marking read (peek). Safe for exploration.
- `await tower.inbox.ack({ message_ids })` → `{ remaining }`. Explicitly mark handled message IDs as read.

### Actions (same inputs as the corresponding tools)

- `tower.init(input)`, `tower.plan(input)`, `tower.spawn(input)`, `tower.merge(input)`, `tower.rebase(input)`, `tower.review(input)`, `tower.send(input)`, `tower.finding(input)`, `tower.mission(input)`, `tower.teardown(input)`.

## Examples

Filter a status snapshot and print only what matters:

```js
const s = await tower.status();
const ready = s.gate.filter(g => g.ready).map(g => `${g.missionId} (${g.branch})`);
console.log({ inbox: s.inbox.count, concurrency: s.concurrency, readyToMerge: ready });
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

Route a blocker back to its mission owner:

```js
await tower.send({ to: 'w2', subject: '[rework] M3', body: 'Fix the failing test in foo.test.ts:42', scope: 'M3' });
```

Gate-driven rebase and merge in one pass:

```js
const results = [];
for (const g of await tower.gate()) {
  if (!g.ready) continue;
  if (g.blocks.some(b => b.reason === 'stale-tip')) {
    await tower.rebase({ mission: g.missionId });
  }
  const merged = await tower.merge({ branch: g.branch });
  results.push({ mission: g.missionId, ok: merged.ok });
}
console.log(results);
```
