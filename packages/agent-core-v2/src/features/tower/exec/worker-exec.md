Run a JavaScript script in the Tower worker sandbox. This is the ONLY tower protocol tool: use `tower.*` inside it for inbox, mission updates, findings, messages, reviews, and completion — never create or edit files under `.tower/comms/` by hand. Top-level `await` is supported. ONLY `console.log(...)` output and the optional `return` value enter your context, so batch protocol reads/writes and print a compact summary.

## Rules

- No file system, `process`, `require`, `fetch`, `eval`, or timers other than `sleep(ms)`. Budget: 64 `tower.*` calls per run, 60s default (`timeout_ms` up to 120s).
- Actions resolve to `{ ok, output, fields }` (check `ok`/`output` instead of catching operational refusals). Read failures and invalid arguments throw.

## Read API

- `await tower.status()` → workspace/mission/roster snapshot for your caller.
- `await tower.missions()` → `{ base, mode, caller, missions, roster }`.
- `await tower.inbox.list({ limit?, include_read? })` → unread messages (or history) WITHOUT marking read: `{ messageId, from, to, subject, body, sentAt }`.
- `await tower.inbox.ack({ message_ids })` → `{ remaining }`. Marks handled messages read.

## Action API

- `tower.mission({ id, status?, note?, blocker?, clear_blockers?, task_done?, task_drop?, task_drop_reason? })`
  - No patch fields = read the mission file. Workers may update ONLY their own mission; `"merged"`, `"abandoned"`, and `scope` are tower-only. `task_drop` requires `task_drop_reason`.
- `tower.send({ to, subject, body, scope?, action?, consent_ref? })` — `to` is `"tower"`, `"all"`, or a roster agent name. Escalate blockers/ambiguity to `"tower"` (`subject: "clarify-request"`); never ask the human directly.
- `tower.finding({ type: "bug" | "improve" | "vuln" | "idea", title, severity?, summary, location?, details, suggested_fix })` — file out-of-scope discoveries instead of fixing them.
- `tower.review({ target, status: "clean" | "p1-Nitems" | "p2-Nitems", merge: "merge" | "fix-then-merge" | "hold", findings, checks?, decision })` — reviewers only; stores notifications automatically (no manual `tower.send`).
- `tower.complete({ report, key_artifacts? })` — workers only; refuses while unread inbox messages remain. `key_artifacts` is required for artifact missions.

## Example

```js
const items = await tower.inbox.list();
if (items.length) {
  console.log(items.map(m => `${m.from}: ${m.subject}`).join('\n'));
  await tower.inbox.ack({ message_ids: items.map(m => m.messageId) });
}
await tower.mission({ id: 'M1', task_done: 'implement' });
const done = await tower.complete({ report: 'Implemented X, tests pass.' });
console.log(done.output);
```
