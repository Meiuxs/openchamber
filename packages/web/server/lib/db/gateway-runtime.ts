import { z } from 'zod';

import { scrubText } from './scrub.js';

import type { Application, ExpressFactory, Request, Response } from '../shared/http-contracts.js';
import type { ManagedPluginEntry } from '../opencode/managed-plugin-config.js';
import { materializeDbhubGatewayPlugin } from './gateway-plugin.js';
import { createDbhubGatewayService, type GatewaySettings } from './gateway-service.js';

export interface DbhubGatewayRuntimeDeps {
  authorizeRequest: (req: Pick<Request, 'socket' | 'headers'>) => boolean;
  resolveSessionDirectory: (sessionID: string) => Promise<string | null>;
  readSettings: () => Promise<GatewaySettings | null> | GatewaySettings | null;
}

const TOOL_ROUTE = '/api/openchamber/dbhub/tool';
const APPROVAL_ROUTE = '/api/openchamber/dbhub/approval';

const toolRequestSchema = z.object({
  tool: z.string().min(1),
  sessionID: z.string().min(1),
  args: z.record(z.string(), z.json()).optional(),
  messageID: z.string().optional(),
  callID: z.string().optional(),
});

const approvalRequestSchema = z.object({
  token: z.string().min(1),
  approved: z.boolean().optional(),
  reason: z.string().optional(),
});

export const createDbhubGatewayRuntime = (options: { instanceDir: string }) => {
  let pluginDirectory: string | null = null;

  const pluginEntries = async (): Promise<ManagedPluginEntry[]> => {
    if (!pluginDirectory) pluginDirectory = await materializeDbhubGatewayPlugin({ instanceDir: options.instanceDir });
    return [pluginDirectory];
  };

  const registerRoutes = (app: Application, express: Pick<ExpressFactory, 'json'>, deps: DbhubGatewayRuntimeDeps): void => {
    const service = createDbhubGatewayService({
      resolveSessionDirectory: deps.resolveSessionDirectory,
      readSettings: deps.readSettings,
    });

    app.post(TOOL_ROUTE, express.json({ limit: '128kb' }), (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!deps.authorizeRequest(req)) {
        res.status(401).json({ ok: false, code: 'unauthorized', message: 'Unauthorized' });
        return;
      }
      const parsed = toolRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ ok: false, code: 'request', message: 'A database tool and session are required' });
        return;
      }
      const body = parsed.data;
      const request: Parameters<typeof service.handleToolCall>[0] = {
        tool: body.tool,
        args: body.args ?? {},
        sessionID: body.sessionID,
      };
      if (body.messageID) request.messageID = body.messageID;
      if (body.callID) request.callID = body.callID;
      void service.handleToolCall(request).then((outcome) => {
        res.json(outcome);
      }).catch((error) => {
        res.status(200).json({
          ok: false,
          code: 'gateway_error',
          message: scrubText(error instanceof Error ? error.message : 'The database gateway request failed'),
        });
      });
    });

    app.post(APPROVAL_ROUTE, express.json({ limit: '16kb' }), (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!deps.authorizeRequest(req)) {
        res.status(401).json({ ok: false, code: 'unauthorized', message: 'Unauthorized' });
        return;
      }
      const parsed = approvalRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ ok: false, code: 'request', message: 'An approval token is required' });
        return;
      }
      const body = parsed.data;
      void service.handleApproval({
        token: body.token,
        approved: body.approved === true,
        reason: body.reason,
      }).then((outcome) => {
        res.json(outcome);
      }).catch((error) => {
        res.status(200).json({
          ok: false,
          code: 'gateway_error',
          message: scrubText(error instanceof Error ? error.message : 'The database approval request failed'),
        });
      });
    });
  };

  return { pluginEntries, registerRoutes };
};

export type DbhubGatewayRuntime = ReturnType<typeof createDbhubGatewayRuntime>;
