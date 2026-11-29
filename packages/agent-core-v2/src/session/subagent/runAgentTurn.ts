import { createControlledPromise } from '@antfu/utils';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import { APIProviderRateLimitError, isProviderRateLimitError } from '#/provider-catalog/errors';

import { linkAbortSignal, userCancellationReason } from '#/_base/utils/abort';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { codePointBoundaryStart } from '#/_base/text/code-points';
import { IEventBus } from '#/app/event/eventBus';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentTaskService } from '#/agent/task/task';
import { TaskTerminatedNotice } from '#/agent/task/taskOps';
import { Error2, ErrorCodes, toKimiErrorPayload, type KimiErrorPayload } from '#/errors';
import {
  IAgentLoopService,
  isMaxStepsExceededError,
  type Turn,
  type TurnResult,
} from '#/agent/loop/loop';
import { CoreLoopEvent, onCoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { agentContextOf } from '#/agent/scopeContext/scopeContext';
import { ISessionUsageService } from '#/session/usage/sessionUsage';

import type { AgentRunCompletion, AgentRunHandle, AgentRunRequest } from './subagent';

export const AGENT_RUN_PROMPT_ORIGIN: PromptOrigin = {
  kind: 'system_trigger',
  name: 'subagent',
};

const SUBAGENT_MAX_TOKENS_ERROR =
  'Subagent turn failed before completing its final summary: reason=max_tokens';

const PARTIAL_OUTPUT_MAX_CHARS = 32 * 1024;
const PARTIAL_OUTPUT_TRUNCATED_MARKER = '[earlier text truncated]';

type CompletedTurnResult = Extract<TurnResult, { readonly type: 'completed' }>;

export interface RunAgentTurnOptions {
  readonly signal: AbortSignal;
  readonly onReady?: () => void;
}

export async function runAgentTurn(
  target: IAgentScopeHandle,
  request: AgentRunRequest,
  options: RunAgentTurnOptions,
): Promise<AgentRunHandle> {
  options.signal.throwIfAborted();
  const loop = target.accessor.get(IAgentLoopService);
  if (request.kind === 'retry') {
    const output = collectLoopOutput(target.accessor.get(IEventBus), options.onReady);
    const completion = awaitRetry(target, options).finally(() => {
      output.dispose();
    });
    return { agentId: target.id, completion, partialOutput: () => output.text() };
  }

  const { id } = loop.submit({
    role: 'user',
    content: [{ type: 'text', text: request.prompt }],
    attributes: { origin: AGENT_RUN_PROMPT_ORIGIN },
  });
  const output = collectRunOutput(target.accessor.get(IEventBus));
  const turn = await loop.waitPrompt(id, 'launched');
  if (turn === undefined) {
    output.dispose();
    throw new Error2(ErrorCodes.INTERNAL, 'Agent turn could not be started');
  }
  output.bind(turn.id);

  if (options.onReady !== undefined) {
    void turn.ready.then(() => options.onReady?.()).catch(() => {});
  }

  const completion = awaitRun(target, turn, options).finally(() => {
    output.dispose();
  });
  return { agentId: target.id, turn, completion, partialOutput: () => output.text() };
}

async function awaitRetry(
  target: IAgentScopeHandle,
  options: RunAgentTurnOptions,
): Promise<AgentRunCompletion> {
  const loop = target.accessor.get(IAgentLoopService);
  return awaitRunCompletion(target, loop, loop.retry(), options);
}

async function awaitRun(
  target: IAgentScopeHandle,
  turn: Turn,
  options: RunAgentTurnOptions,
): Promise<AgentRunCompletion> {
  const loop = target.accessor.get(IAgentLoopService);
  return awaitRunCompletion(target, loop, turn.result, options, turn.id);
}

async function awaitRunCompletion(
  target: IAgentScopeHandle,
  loop: IAgentLoopService,
  initialResult: Promise<TurnResult | undefined>,
  options: RunAgentTurnOptions,
  initialTurnId?: number,
): Promise<AgentRunCompletion> {
  return new SubagentRunLifecycle(target, loop, options.signal, initialTurnId).run(initialResult);
}

type RunPhase = 'launching' | 'running' | 'waiting_background' | 'terminal';

class SubagentRunLifecycle {
  private readonly tasks: IAgentTaskService;
  private readonly controller = new AbortController();
  private readonly unlink: () => void;
  private readonly subscriptions: IDisposable[] = [];
  private quiescence = createControlledPromise<TurnResult | undefined>();
  private phase: RunPhase = 'launching';
  private followUpPending = false;
  private observedTurnId: number | undefined;
  private abortCleanup: Promise<void> | undefined;
  private settling = false;
  private disposed = false;

  constructor(
    private readonly target: IAgentScopeHandle,
    private readonly loop: IAgentLoopService,
    signal: AbortSignal,
    private readonly initialTurnId?: number,
  ) {
    this.tasks = target.accessor.get(IAgentTaskService);
    const bus = target.accessor.get(IEventBus);
    void this.quiescence.catch(() => {});
    this.unlink = linkAbortSignal(signal, this.controller);
    this.subscriptions.push(
      bus.subscribe(CoreLoopEvent, (envelope) => this.onLoopEvent(envelope.event)),
      bus.subscribe(TaskTerminatedNotice, () => this.onTasksChanged()),
      this.tasks.onDidChangeTask(() => this.onTasksChanged()),
    );
    this.controller.signal.addEventListener('abort', this.onAbort, { once: true });
    if (this.controller.signal.aborted) this.onAbort();
  }

  async run(initialResult: Promise<TurnResult | undefined>): Promise<AgentRunCompletion> {
    try {
      const first = await initialResult;
      if (first === undefined) {
        throw new Error2(ErrorCodes.INTERNAL, 'Agent turn could not be started');
      }
      if (this.controller.signal.aborted) await this.abortCleanup;
      let lastResult = await this.waitQuiescent();
      if (this.controller.signal.aborted) {
        const reason = this.controller.signal.reason ?? userCancellationReason();
        await this.abortCleanup;
        await stopChildTasks(this.tasks, this.loop, reason);
        lastResult = await this.waitQuiescent();
        this.controller.signal.throwIfAborted();
      }
      const initial = classifyTurnResult(first);
      const result = classifyTurnResult(lastResult ?? initial);
      const summary = latestAssistantText(this.loop.history());
      const stopReason = result.stopReason;
      if (summary.trim().length === 0) {
        throw new Error2(
          ErrorCodes.AGENT_NO_FINAL_MESSAGE,
          noFinalMessageError(stopReason),
          stopReason === undefined ? undefined : { details: { stopReason } },
        );
      }
      const usage = this.target.accessor.get(ISessionUsageService)?.status(agentContextOf(this.target)).total;
      return { summary, usage, stopReason };
    } finally {
      this.dispose();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.signal.removeEventListener('abort', this.onAbort);
    this.unlink();
    for (const subscription of this.subscriptions.splice(0)) subscription.dispose();
    if (this.controller.signal.aborted) this.onAbort();
  }

  private readonly onAbort = (): void => {
    const reason = this.controller.signal.reason ?? userCancellationReason();
    this.loop.cancel(undefined, reason);
    this.abortCleanup ??= stopChildTasks(this.tasks, this.loop, reason);
  };

  private onLoopEvent(event: LoopEmitted): void {
    if (this.disposed || this.phase === 'terminal') return;
    if (event.type === 'turn.started' || event.type === 'step.started') {
      this.observedTurnId ??= event.turnId;
      if (event.turnId === this.initialTurnId || event.turnId === this.observedTurnId) return;
      this.followUpPending = true;
      if (this.phase !== 'launching') this.phase = 'running';
      return;
    }
    if (event.type === 'turn.resumed' || event.type === 'prompt.submitted' || event.type === 'prompt.notified') {
      this.followUpPending = true;
      if (this.phase !== 'launching') this.phase = 'running';
      return;
    }
    if (event.type === 'turn.ended') {
      this.followUpPending = event.continuation === 'turn' || this.hasActiveOrQueuedFollowUp();
      this.evaluatePhase();
      return;
    }
    if (event.type !== 'prompt.canceled' || !event.canceled) return;
    this.followUpPending = event.startingTurnId !== undefined
      ? this.loop.snapshot().queue.length > 0
      : this.hasActiveOrQueuedFollowUp();
    this.evaluatePhase();
  }

  private onTasksChanged(): void {
    if (this.disposed || this.phase === 'terminal' || this.phase === 'launching') return;
    if (!this.hasActiveOrQueuedFollowUp()) this.followUpPending = false;
    this.evaluatePhase();
  }

  private hasActiveOrQueuedFollowUp(): boolean {
    const snapshot = this.loop.snapshot();
    if (snapshot.queue.length > 0) return true;
    const activeId = snapshot.activeTurnId;
    if (activeId === undefined || activeId === this.initialTurnId || activeId === this.observedTurnId) {
      return false;
    }
    return snapshot.state === 'running';
  }

  private evaluatePhase(): void {
    if (this.disposed || this.phase === 'terminal' || this.phase === 'launching') return;
    if (this.followUpPending) {
      this.phase = 'running';
      return;
    }
    if (this.tasks.list(true).length > 0) {
      this.phase = 'waiting_background';
      return;
    }
    this.requestSettle();
  }

  private waitQuiescent(): Promise<TurnResult | undefined> {
    if (this.phase === 'terminal' && !this.controller.signal.aborted) {
      return this.quiescence;
    }
    if (this.phase === 'terminal') {
      this.quiescence = createControlledPromise<TurnResult | undefined>();
      void this.quiescence.catch(() => {});
    }
    if (this.phase === 'launching') this.followUpPending = this.hasActiveOrQueuedFollowUp();
    else if (this.hasActiveOrQueuedFollowUp()) this.followUpPending = true;
    this.phase = 'running';
    this.evaluatePhase();
    return this.quiescence;
  }

  private requestSettle(): void {
    if (this.settling || this.followUpPending) return;
    if (this.tasks.list(true).length > 0) {
      this.phase = 'waiting_background';
      return;
    }
    this.settling = true;
    void this.settleLoop();
  }

  private async settleLoop(): Promise<void> {
    try {
      const result = await this.loop.settled();
      this.onLoopSettled(result);
    } catch (error) {
      if (this.disposed || this.phase === 'terminal') return;
      this.phase = 'terminal';
      this.quiescence.reject(toRunError(error));
    }
  }

  private onLoopSettled(result: TurnResult | undefined): void {
    this.settling = false;
    if (this.disposed || this.phase === 'terminal') return;
    if (this.hasActiveOrQueuedFollowUp()) this.followUpPending = true;
    if (this.followUpPending) {
      this.phase = 'running';
      return;
    }
    if (this.tasks.list(true).length > 0) {
      this.phase = 'waiting_background';
      return;
    }
    this.phase = 'terminal';
    this.quiescence.resolve(result);
  }
}

async function stopChildTasks(
  tasks: IAgentTaskService,
  loop: IAgentLoopService,
  reason: unknown,
): Promise<void> {
  const active = tasks.list(true);
  if (active.length === 0) return;
  loop.suppressTaskNotifications(active.map((task) => task.taskId));
  const message = toRunError(reason).message;
  await Promise.all(active.map((task) => tasks.stop(task.taskId, message)));
}

function classifyTurnResult(result: TurnResult): CompletedTurnResult {
  switch (result.type) {
    case 'completed':
      if (result.truncated) {
        throw new Error2(ErrorCodes.AGENT_MAX_TOKENS_EXCEEDED, SUBAGENT_MAX_TOKENS_ERROR);
      }
      return result;
    case 'failed': {
      const error = result.error;
      if (isProviderRateLimitError(error)) throw error;
      const payload = toKimiErrorPayload(error);
      if (payload.code === ErrorCodes.PROVIDER_RATE_LIMIT) {
        throw providerRateLimitErrorFromPayload(payload);
      }
      if (isMaxStepsExceededError(error)) {
        throw maxStepsErrorFromPayload(payload);
      }
      throw toRunError(error);
    }
    case 'cancelled':
      throw toRunError(result.reason ?? userCancellationReason());
  }
}

function noFinalMessageError(stopReason: string | undefined): string {
  const base = 'Subagent turn ended without a final message';
  return stopReason === undefined ? `${base}.` : `${base} (stop reason: ${stopReason}).`;
}

function maxStepsErrorFromPayload(payload: KimiErrorPayload): Error2 {
  const maxSteps = payload.details?.['maxSteps'];
  const cap = typeof maxSteps === 'number' ? ` (maxSteps=${String(maxSteps)})` : '';
  return new Error2(
    ErrorCodes.LOOP_MAX_STEPS_EXCEEDED,
    `Subagent hit the per-turn step cap${cap} before finishing its handoff.`,
    typeof maxSteps === 'number' ? { details: { maxSteps } } : undefined,
  );
}

function toRunError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (error === undefined || error === null) return new Error('Agent turn failed');
  return new Error(stringifyRunError(error));
}

function stringifyRunError(value: unknown): string {
  if (typeof value === 'string') return value;
  return String(value);
}

function providerRateLimitErrorFromPayload(error: KimiErrorPayload): APIProviderRateLimitError {
  const requestId =
    typeof error.details?.['requestId'] === 'string' ? error.details['requestId'] : null;
  const statusCode = error.details?.['statusCode'];
  return new APIProviderRateLimitError(error.message, requestId, null, null, {
    statusCode: typeof statusCode === 'number' ? statusCode : undefined,
  });
}

function latestAssistantText(messages: readonly ContextMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== 'assistant') continue;
    return contentText(message.content);
  }
  return '';
}

function contentText(content: ContextMessage['content']): string {
  if (typeof content === 'string') return content;
  return content
    .filter((part): part is Extract<(typeof content)[number], { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

interface RunOutputCollector extends IDisposable {
  bind(turnId: number | undefined): void;
  text(): string;
}

interface LoopOutputCollector extends IDisposable {
  text(): string;
}

function collectLoopOutput(bus: IEventBus, onReady?: () => void): LoopOutputCollector {
  const text = new RunText();
  let ready = false;
  const subscriptions = [
    onCoreLoopEvent(bus, 'step.started', () => {
      text.startStep();
      if (ready) return;
      ready = true;
      onReady?.();
    }),
    onCoreLoopEvent(bus, 'llm.delta.part', (event) => {
      if (event.part.type !== 'text') return;
      text.append(event.part.text);
    }),
    onCoreLoopEvent(bus, 'llm.retry', (event) => {
      if (event.reason === 'recovery') return;
      text.discardStep();
    }),
  ];
  return {
    text: () => text.render(),
    dispose() {
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
    },
  };
}

function collectRunOutput(bus: IEventBus): RunOutputCollector {
  const turns = new Map<number, RunText>();
  let bound = false;
  let boundTurnId: number | undefined;
  const textOf = (turnId: number): RunText | undefined => {
    if (bound && turnId !== boundTurnId) return undefined;
    let text = turns.get(turnId);
    if (text === undefined) {
      text = new RunText();
      turns.set(turnId, text);
    }
    return text;
  };
  const subscriptions = [
    onCoreLoopEvent(bus, 'step.started', (event) => {
      textOf(event.turnId)?.startStep();
    }),
    onCoreLoopEvent(bus, 'llm.delta.part', (event) => {
      if (event.part.type !== 'text') return;
      textOf(event.turnId)?.append(event.part.text);
    }),
    onCoreLoopEvent(bus, 'llm.retry', (event) => {
      if (event.reason === 'recovery') return;
      textOf(event.turnId)?.discardStep();
    }),
  ];
  return {
    bind(turnId) {
      bound = true;
      boundTurnId = turnId;
      for (const id of turns.keys()) {
        if (id !== turnId) turns.delete(id);
      }
    },
    text() {
      return boundTurnId === undefined ? '' : (turns.get(boundTurnId)?.render() ?? '');
    },
    dispose() {
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
    },
  };
}

class RunText {
  private readonly steps: string[] = [];
  private length = 0;
  private truncated = false;

  startStep(): void {
    this.steps.push('');
  }

  append(delta: string): void {
    if (this.steps.length === 0) this.steps.push('');
    this.steps[this.steps.length - 1] += delta;
    this.length += delta.length;
    if (this.length > PARTIAL_OUTPUT_MAX_CHARS * 2) {
      this.dropHead(this.length - PARTIAL_OUTPUT_MAX_CHARS);
    }
  }

  discardStep(): void {
    const last = this.steps.length - 1;
    if (last < 0) return;
    this.length -= this.steps[last]!.length;
    this.steps[last] = '';
  }

  render(): string {
    const text = this.steps
      .map((step) => step.trim())
      .filter((step) => step.length > 0)
      .join('\n\n');
    const start = codePointBoundaryStart(text, Math.max(0, text.length - PARTIAL_OUTPUT_MAX_CHARS));
    const kept = text.slice(start);
    if (kept.length === 0 || (!this.truncated && start === 0)) return kept;
    return `${PARTIAL_OUTPUT_TRUNCATED_MARKER}\n${kept}`;
  }

  private dropHead(excess: number): void {
    this.truncated = true;
    let remaining = excess;
    while (this.steps.length > 1 && this.steps[0]!.length <= remaining) {
      const dropped = this.steps.shift()!;
      remaining -= dropped.length;
      this.length -= dropped.length;
    }
    if (remaining === 0) return;
    const first = this.steps[0]!;
    const start = codePointBoundaryStart(first, Math.min(remaining, first.length));
    this.steps[0] = first.slice(start);
    this.length -= start;
  }
}
