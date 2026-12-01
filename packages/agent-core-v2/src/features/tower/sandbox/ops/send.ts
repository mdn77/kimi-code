import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { ISessionEventBus } from '#/app/event/eventBus';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import type { ExecutableTool, ToolExecution } from '#/tool/toolContract';

import { TowerSendInputSchema, type TowerSendInput } from '../schemas';
import { deliverTowerMessage } from './delivery';
import { newTowerStore, runTowerTool } from './support';

export class TowerSendOp implements ExecutableTool<TowerSendInput> {
  readonly name = 'TowerSend' as const;
  readonly description = 'Send a tower inbox message';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerSendInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionEventBus private readonly sessionBus: ISessionEventBus,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
  ) {}

  resolveExecution(args: TowerSendInput): ToolExecution {
    return {
      description: `Sending tower message to ${args.to}: ${args.subject}`,
      approvalRule: this.name,
      execute: () =>
        runTowerTool(async () => {
          const store = newTowerStore(this.sessionContext);
          const resolved = await store.resolveMessagingCaller(
            await store.loadOrRecover(),
            this.scopeContext.agentId,
          );
          const caller = resolved.caller;
          const to = args.to.trim();
          const sent = await store.sendDetailed(caller, {
            to,
            subject: args.subject,
            body: args.body,
            scope: args.scope,
            action: args.action,
            consentRef: args.consent_ref,
          });
          const delivery = deliverTowerMessage(
            {
              sessionBus: this.sessionBus,
              toolExecutor: this.tasks,
              agentLifecycle: this.agentLifecycle,
              state: resolved.state,
            },
            sent,
          );
          const lines = [`message sent to ${args.to}\nfile: ${sent.item.file}${delivery}`];
          if (resolved.placeholder === true) {
            lines.push(
              `note: the tower state was recovered after a loss, so your roster entry was reconstructed as placeholder "${caller}" — your original name and mission assignment are gone; the recovered state's recoveredAt marker reminds the tower to report the history loss to the user`,
            );
          }
          if (sent.activityLogError !== undefined) {
            lines.push(`activity log error: ${sent.activityLogError}`);
          }
          return {
            output: lines.join('\n'),
            isError: sent.activityLogError === undefined ? undefined : true,
          };
        }),
    };
  }
}
