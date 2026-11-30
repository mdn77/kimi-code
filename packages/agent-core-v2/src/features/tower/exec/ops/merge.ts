import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentTowerService } from '#/features/tower/tower';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import type { ExecutableTool, ToolExecution } from '#/tool/toolContract';

import { TowerMergeInputSchema, type TowerMergeInput } from '../schemas';
import { newTowerStore, runTowerTool, TOWER_MAIN_AGENT_ONLY } from './support';

export class TowerMergeOp implements ExecutableTool<TowerMergeInput> {
  readonly name = 'TowerMerge' as const;
  readonly description = 'Merge a tower mission branch into the base branch';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerMergeInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
    @IAgentTowerService private readonly tower: IAgentTowerService,
  ) {}

  resolveExecution(args: TowerMergeInput): ToolExecution {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) {
      return {
        isError: true,
        output: TOWER_MAIN_AGENT_ONLY,
      };
    }
    return {
      description: `Merging tower branch: ${args.branch}`,
      approvalRule: this.name,
      execute: () =>
        runTowerTool(async () => {
          const store = newTowerStore(this.sessionContext);
          const result = await this.tower.withBranchLease(args.branch, () =>
            store.merge(args.branch, { activeAgentIds: () => this.activeAgentIds() }),
          );
          const {
            status,
            mergeCommit,
            conflictsWith,
            evaluatedBranchTip,
            currentBranchTip,
          } = result;
          if (status === 'advanced') {
            if (result.noop === true) {
              return {
                isError: true,
                output: `SURVEY NOT CLOSED: ${args.branch} advanced from the evaluated zero-diff tip ${evaluatedBranchTip} to ${currentBranchTip} before the mission could be closed — no git merge was performed and the mission was not marked merged; re-evaluate the new tip`,
              };
            }
            return {
              isError: true,
              output: [
                `PARTIAL MERGE: only the evaluated commit ${evaluatedBranchTip} of ${args.branch} was merged (merge commit ${mergeCommit}).`,
                `${args.branch} advanced during the merge to ${currentBranchTip}; that newer tip and any commits after ${evaluatedBranchTip} were NOT merged.`,
                'The mission was not marked merged. Review the new exact tip, then retry tower.merge; an artifact mission instead needs fresh artifact acceptance on that tip. Do not treat the partial merge as a completed mission merge.',
              ].join('\n'),
            };
          }
          const after = await store.load();
          const allClosed =
            after.missions.length > 0 &&
            after.missions.every(
              (mission) => mission.status === 'merged' || mission.status === 'abandoned',
            );
          const teardownHint =
            'Every mission is now merged or abandoned — ready for tower.teardown() (branches and .tower/comms/ are kept; dirty worktrees are protected).';
          if (status === 'noop') {
            return {
              output: [
                `${args.branch} is a read-only survey with a zero-diff branch — mission marked merged, no git merge needed.`,
                allClosed
                  ? teardownHint
                  : 'Continue with the remaining missions in Dependency Flow order.',
              ].join('\n'),
            };
          }
          const lines = [
            `merged ${args.branch} (merge commit ${mergeCommit.slice(0, 7)})`,
            `full commit: ${mergeCommit}`,
          ];
          if (conflictsWith.length > 0) {
            lines.push(
              '',
              'These unmerged branches changed the same files and now likely conflict with the base:',
              ...conflictsWith.map(
                (conflict) => `- ${conflict.branch}: ${conflict.files.join(', ')}`,
              ),
              'For each affected mission, follow the next structured refusal: tower.rebase while its worker is idle (or ask the worker to rebase mid-turn). Conflict-free rebase preserves build review binding; artifact missions instead require fresh artifact acceptance after the tip moves. Real conflicts must be resolved before another merge.',
            );
          } else if (allClosed) {
            lines.push(`The mission is now marked merged. ${teardownHint}`);
          } else {
            lines.push('The mission is now marked merged. Continue with the remaining missions in Dependency Flow order.');
          }
          return { output: lines.join('\n') };
        }),
    };
  }

  private activeAgentIds(): ReadonlySet<string> {
    return new Set(
      this.tasks.handlers().flatMap((handler) => {
        const task = handler.snapshot().fields.task;
        return task?.kind === 'agent' && task.agentId !== undefined ? [task.agentId] : [];
      }),
    );
  }
}
