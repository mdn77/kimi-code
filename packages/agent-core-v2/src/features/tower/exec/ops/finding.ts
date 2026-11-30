import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import type { ExecutableTool, ToolExecution } from '#/tool/toolContract';

import { TowerFindingInputSchema, type TowerFindingInput } from '../schemas';
import { callerName, newTowerStore, runTowerTool } from './support';

export class TowerFindingOp implements ExecutableTool<TowerFindingInput> {
  readonly name = 'TowerFinding' as const;
  readonly description = 'File a tower finding';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerFindingInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  resolveExecution(args: TowerFindingInput): ToolExecution {
    return {
      description: `Filing tower ${args.type} finding: ${args.title}`,
      approvalRule: this.name,
      execute: () =>
        runTowerTool(async () => {
          const store = newTowerStore(this.sessionContext);
          const state = await store.load();
          const caller = callerName(this.scopeContext.agentId, store, state);
          const rel = await store.fileFinding(caller, {
            type: args.type,
            title: args.title,
            severity: args.severity,
            summary: args.summary,
            location: args.location,
            details: args.details,
            suggestedFix: args.suggested_fix,
          });
          return {
            output: `finding filed: ${rel}\nThe tower will route it — do not fix out-of-scope issues yourself.`,
          };
        }),
    };
  }
}
