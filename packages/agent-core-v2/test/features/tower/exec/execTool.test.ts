import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it, vi, type TestContext } from 'vitest';

import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { ToolCallStarted, ToolResultEvent } from '#/agent/toolExecutor/toolExecutorEvents';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { TowerStore } from '#/features/tower/protocol/index';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import { _setTowerFeatureAssembledForTests } from '#/features/tower/towerFeature';
import { ITowerExecTool } from '#/features/tower/tools/exec/exec';
import { ITowerInitTool } from '#/features/tower/tools/init/init';
import type { ExecutableToolContext, ExecutableToolResult } from '#/tool/toolContract';

import { stubFlag } from '../../../app/flag/stubs';
import {
  agentService,
  appService,
  testkitAgentFixtures,
  type TestAgentContext,
} from '../../../harness';
import { executeTool } from '../../../tools/fixtures/execute-tool';

const execFileAsync = promisify(execFile);

_setTowerFeatureAssembledForTests(true);

async function initGitRepo(repo: string): Promise<void> {
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.email', 'tower-test@example.com'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.name', 'Tower Test'], { cwd: repo });
}

async function withTowerAgent(
  context: TestContext,
  body: (agent: TestAgentContext, repo: string) => Promise<void>,
  opts: {
    readonly permission?: 'auto' | 'manual';
    readonly approval?: IAgentToolApprovalService;
    readonly initialize?: boolean;
  } = {},
): Promise<void> {
  const repo = await mkdtemp(join(tmpdir(), 'tower-exec-'));
  try {
    await initGitRepo(repo);
    await writeFile(join(repo, 'README.md'), '# fixture\n');
    await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'initial'], { cwd: repo });
    const fixtures = testkitAgentFixtures(
      appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)),
      ...(opts.approval === undefined
        ? []
        : [agentService(IAgentToolApprovalService, opts.approval)]),
      { cwd: repo },
    );
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await agent.restorePersisted();
        await agent.rpc.setPermission({ mode: opts.permission ?? 'auto' });
        await agent.get(IAgentTowerService).enter();
        if (opts.initialize === false) {
          await body(agent, repo);
          return;
        }
        const signal = new AbortController().signal;
        const init = await executeTool(agent.get(ITowerInitTool), {
          args: {},
          turnId: 1,
          toolCallId: 'init_1',
          signal,
        });
        expect(init.isError, outputText(init)).not.toBe(true);
        await body(agent, repo);
      });
    });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

function outputText(result: ExecutableToolResult): string {
  return typeof result.output === 'string'
    ? result.output
    : result.output.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function execContext(toolCallId = 'exec_1'): Pick<
  ExecutableToolContext,
  'turnId' | 'toolCallId' | 'signal'
> {
  return { turnId: 2, toolCallId, signal: new AbortController().signal };
}

describe('TowerExecTool', () => {
  it('registers TowerExec on tower entry and unregisters on exit', async (context) => {
    await withTowerAgent(context, async (agent) => {
      expect(agent.get(IAgentToolRegistryService).resolve('TowerExec')).toBeDefined();
      await agent.get(IAgentTowerService).exit();
      expect(agent.get(IAgentToolRegistryService).resolve('TowerExec')).toBeUndefined();
    }, { initialize: false });
  });

  it('distills status, missions, and gate into a compact summary', async (context) => {
    await withTowerAgent(context, async (agent) => {
      const result = await executeTool(agent.get(ITowerExecTool), {
        args: {
          code: `
            const s = await tower.status();
            const m = await tower.missions();
            const g = await tower.gate();
            console.log(JSON.stringify({
              initialized: s.initialized,
              base: m.base,
              missions: m.missions.length,
              openGates: g.length,
            }));
          `,
        },
        ...execContext(),
      });
      expect(result.isError, outputText(result)).not.toBe(true);
      expect(result.output).toBe(
        JSON.stringify({ initialized: true, base: 'main', missions: 0, openGates: 0 }),
      );
      expect(outputText(result).length).toBeLessThan(200);
    });
  });

  it('peeks inbox without consuming it and acks only handled message ids', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const store = new TowerStore(repo);
      await store.send('w1', { to: 'tower', subject: 'review-request: M1', body: 'please review M1' });
      await store.send('w2', { to: 'tower', subject: 'heartbeat', body: 'still running' });

      const result = await executeTool(agent.get(ITowerExecTool), {
        args: {
          code: `
            const first = await tower.inbox.list({ limit: 10 });
            const second = await tower.inbox.list({ limit: 10 });
            const review = first.find(m => m.subject.startsWith('review-request'));
            await tower.inbox.ack({ message_ids: [review.messageId] });
            const remaining = await tower.inbox.list({ limit: 10 });
            console.log(JSON.stringify({
              first: first.length,
              second: second.length,
              acked: review.subject,
              remaining: remaining.map(m => m.subject),
            }));
          `,
        },
        ...execContext(),
      });
      expect(result.isError, outputText(result)).not.toBe(true);
      expect(JSON.parse(outputText(result))).toEqual({
        first: 2,
        second: 2,
        acked: 'review-request: M1',
        remaining: ['heartbeat'],
      });
    });
  });

  it('delegates mutations to real tools with observable inner calls and keeps payloads out of the model context', async (context) => {
    await withTowerAgent(context, async (agent, repo) => {
      const started: string[] = [];
      const finished: string[] = [];
      const bus = agent.get(IEventBus);
      const sub1 = bus.subscribe(ToolCallStarted, (e) => started.push(`${e.name}:${e.toolCallId}`));
      const sub2 = bus.subscribe(ToolResultEvent, (e) => finished.push(e.toolCallId));
      try {
        const result = await executeTool(agent.get(ITowerExecTool), {
          args: {
            code: `
              const r = await tower.finding({
                type: 'idea',
                title: 'bulk finding',
                summary: 's',
                details: 'BULK_PAYLOAD_'.repeat(200),
                suggested_fix: 'f',
              });
              console.log(JSON.stringify({ ok: r.ok }));
            `,
          },
          ...execContext('exec_1'),
        });
        expect(result.isError, outputText(result)).not.toBe(true);
        expect(result.output).toBe('{"ok":true}');
        expect(outputText(result)).not.toContain('BULK_PAYLOAD_');
        expect(started).toContain('TowerFinding:exec_1:1');
        expect(finished).toContain('exec_1:1');

        const findingsDir = join(repo, '.tower/comms/findings');
        const files = await readdir(findingsDir);
        expect(files.length).toBeGreaterThan(0);

        const contextText = agent.allEvents
          .filter((entry) => entry.type === '[wire]' && entry.event === 'context.append_message')
          .map((entry) => JSON.stringify(entry.args))
          .join('\n');
        expect(contextText).not.toContain('BULK_PAYLOAD_');
      } finally {
        sub1.dispose();
        sub2.dispose();
      }
    });
  });

  it('still routes delegated mutations through the permission gate in manual mode', async (context) => {
    const requestToolApproval = vi.fn(async () => ({
      veto: { output: 'denied in test', isError: true as const },
    }));
    const approval = {
      _serviceBrand: undefined,
      requestToolApproval,
      resolvePermissionResolution: async () => undefined,
      formatDenyMessage: (message: string) => message,
      formatApprovalRejectionMessage: (_name: unknown, result: { decision: string }) => `denied: ${result.decision}`,
    } as unknown as IAgentToolApprovalService;

    await withTowerAgent(context, async (agent, repo) => {
      const result = await executeTool(agent.get(ITowerExecTool), {
        args: {
          code: `
            const r = await tower.send({ to: 'all', subject: 's', body: 'b' });
            console.log(JSON.stringify({ ok: r.ok, output: r.output }));
          `,
        },
        ...execContext(),
      });
      expect(result.isError, outputText(result)).not.toBe(true);
      expect(result.output).toContain('"ok":false');
      expect(result.output).toContain('denied in test');
      expect(requestToolApproval).toHaveBeenCalledOnce();
      const store = new TowerStore(repo);
      expect(await store.readUnreadInbox('all', 10)).toEqual([]);
    }, { permission: 'manual', approval });
  });

  it('stops runaway scripts at the operation budget', async (context) => {
    await withTowerAgent(context, async (agent) => {
      const result = await executeTool(agent.get(ITowerExecTool), {
        args: {
          code: 'for (let i = 0; i < 100; i++) await tower.missions();',
        },
        ...execContext(),
      });
      expect(result.isError).toBe(true);
      expect(outputText(result)).toContain('operation budget');
    });
  });

  it('rejects TowerExec when tower mode is not active', async (context) => {
    await withTowerAgent(context, async (agent) => {
      await agent.get(IAgentTowerService).exit();
      const result = await executeTool(agent.get(ITowerExecTool), {
        args: { code: "console.log('x');" },
        ...execContext(),
      });
      expect(result.isError).toBe(true);
      expect(outputText(result)).toContain('tower mode is not active');
    });
  });

  it('rejects TowerExec from non-main agents', async (context) => {
    await withTowerAgent(context, async (agent) => {
      const scope = agent.get(IAgentScopeContext);
      vi.spyOn(scope, 'agentId', 'get').mockReturnValue('agent-worker');
      const result = await executeTool(agent.get(ITowerExecTool), {
        args: { code: "console.log('x');" },
        ...execContext(),
      });
      expect(result.isError).toBe(true);
      expect(outputText(result)).toContain('only supported by the main agent');
    });
  });
});
