import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IAgentTowerService } from '#/features/tower/tower';
import {
  TowerProtocolError,
  type TowerReanchorMissionDigest,
} from '#/features/tower/protocol/index';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import type { ExecutableTool, ToolExecution } from '#/tool/toolContract';

import { TowerInitInputSchema, type TowerInitInput } from '../schemas';
import {
  newTowerStore,
  runTowerTool,
  TOWER_MAIN_AGENT_ONLY,
  TOWER_MODE_USER_ENABLED_ONLY,
} from './support';

export class TowerInitOp implements ExecutableTool<TowerInitInput> {
  readonly name = 'TowerInit' as const;
  readonly description = 'Initialize or re-anchor the tower workspace';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerInitInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @ISessionManager private readonly sessions: ISessionManager,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  resolveExecution(args: TowerInitInput): ToolExecution {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) {
      return {
        isError: true,
        output: TOWER_MAIN_AGENT_ONLY,
      };
    }
    if (!this.tower.isActive) {
      return {
        isError: true,
        output: TOWER_MODE_USER_ENABLED_ONLY,
      };
    }
    return {
      description: 'Initializing tower workspace',
      approvalRule: this.name,
      execute: () =>
        runTowerTool(async () => {
          const store = newTowerStore(this.sessionContext);
          const priorOwner = await store.load().then(
            (state) => state.sessionId,
            () => undefined,
          );
          if (
            priorOwner !== undefined &&
            priorOwner !== this.sessionContext.sessionId &&
            this.sessions.get(priorOwner) !== undefined
          ) {
            throw new TowerProtocolError(
              `tower workspace is owned by a live session (${priorOwner}) — adopting it would retire that session's roster. Use the tower from that session, or close it first.`,
            );
          }
          const result = await store.init(this.sessionContext.sessionId, args.base);
          return {
            output: [
              result.created
                ? 'tower workspace initialized'
                : 'tower workspace already initialized — existing state preserved',
              `base branch: ${result.base}`,
              ...(result.rebasedFrom !== undefined
                ? [
                    `base re-anchored from "${result.rebasedFrom}" to "${result.base}" — open missions now evaluate against "${result.base}"`,
                  ]
                : []),
              ...(result.rebaseDigest?.missions.map(reanchorMissionLine) ?? []),
              ...(result.checkout !== result.base
                ? [
                    result.checkout === 'HEAD'
                      ? `note: the main checkout is in a detached HEAD state — merges stay blocked until the base is checked out (git checkout ${result.base})`
                      : `note: the main checkout is on "${result.checkout}", not base "${result.base}" — merges stay blocked until it is switched over (git checkout ${result.base})`,
                  ]
                : []),
              'workspace: .tower/ (comms under .tower/comms/, worktrees under .tower/worktrees/)',
              ...(result.openMissions.length > 0
                ? [
                    `carried-over open missions: ${result.openMissions.join(', ')} — their scopes are still reserved. Continue them (tower.spawn fresh workers), or — when they belong to an unrelated earlier task — abandon them first (tower.mission({ id, status: "abandoned" })) so a new plan can use those files.`,
                  ]
                : []),
              ...(result.retiredAgents.length > 0
                ? [
                    `adopted from a previous session — retired its stale roster entries: ${result.retiredAgents.join(', ')}. ` +
                      'Their agents belong to the dead session and cannot be resumed; missions and worktrees are preserved — tower.spawn fresh workers to continue them.',
                  ]
                : []),
              '',
              'Tower mode is active and the tower tool set is enabled.',
              'Next: split the work with tower.plan (one mission per disjoint file scope), then tower.spawn a worker per mission. Assign independent reviewers for their branches, and merge with tower.merge only after a clean review with merge verdict "merge".',
            ].join('\n'),
          };
        }),
    };
  }
}

function reanchorMissionLine(mission: TowerReanchorMissionDigest): string {
  const prefix = `mission ${mission.id} (${mission.branch}): ${mission.relation}`;
  switch (mission.relation) {
    case 'up-to-date':
      return `${prefix} — the branch already contains the new base tip; no rebase is required by this re-anchor`;
    case 'stale':
      return `${prefix} — the new base is not an ancestor of this branch tip; run tower.rebase({ mission: "${mission.id}" }) before merging`;
    case 'no-branch':
      return `${prefix} — no branch exists yet; spawn first, then evaluate its relation before merging`;
  }
}
