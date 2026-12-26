import type { Application, ExpressFactory } from '../shared/http-contracts.js';

import { codeGraphRestartHint } from '../codegraph/restart-hint.js';
import { createCodeGraphInstructions, withCodeGraphInstruction } from '../codegraph/instructions.js';
import { createCodeGraphWiring, registerCodeGraphProjectRoutes, type CodeGraphWiring, type CodeGraphWiringDeps } from '../codegraph/wiring.js';
import { setGuestConfigurationNote } from '../guests/catalog.js';
import { stopGuestService } from '../guests/service.js';
import { createIssueDispatcher } from '../local/dispatcher.js';
import { createServerRateGateRuntime } from '../rate-gate/server-runtime.js';
import type { RateGateFailoverMove } from '../rate-gate/runtime.js';
import { configureWorktreeLocationSettings } from './worktree-location.js';
import { createDbhubGatewayRuntime, type DbhubGatewayRuntimeDeps } from '../db/gateway-runtime.js';
import { availabilityFromRuntimeOptions, setDbGatewayAvailability } from '../db/gateway-availability.js';

export const BUILTIN_CODEGRAPH_GUEST_ID = 'openchamber-builtin-codegraph';

export type ForkRateGateRuntime = ReturnType<typeof createServerRateGateRuntime>;

export const createRateGateFailoverCallbacks = (
  getRuntime: () => ForkRateGateRuntime | null | undefined,
) => ({
  onSessionMove: (move: RateGateFailoverMove) => getRuntime()?.noteFailoverMove(move),
  onAccountSwitch: () => getRuntime()?.invalidateAccount(),
  onBorrowEnd: (providerID: string) => getRuntime()?.invalidateAccount(providerID),
});

type IssueDispatchDeps = Pick<
  Parameters<typeof createIssueDispatcher>[0],
  'listProjects' | 'getTracker' | 'createClient' | 'waitForOpenCodeReady' | 'onSessionCreated'
>;
type RateGateDeps = Omit<Parameters<typeof createServerRateGateRuntime>[0], 'instanceDir'>;
type CodeGraphDeps = Omit<CodeGraphWiringDeps, 'moduleDirectory' | 'dataDirectory' | 'onRuntimeChanged'>;
type GuestInstructionList = Parameters<typeof withCodeGraphInstruction>[0];
type GuestInstructions = {
  forDirectory: (directory: string | null, guestIds: Set<string>) => Promise<GuestInstructionList>;
};

export type ForkRuntimeOptions = {
  moduleDirectory: string;
  dataDirectory: string;
  isExternalOpenCode: () => boolean;
  skipOpenCodeStart: () => boolean;
  restartOpenCode: (reason: string) => Promise<void>;
  refreshManagedConfig: () => Promise<void> | void;
  broadcastUiEvent: (event: { type: string; properties: object }) => void;
};

export const createForkRuntime = (options: ForkRuntimeOptions) => {
  let codeGraph: CodeGraphWiring | null = null;
  let dbhubGateway: ReturnType<typeof createDbhubGatewayRuntime> | null = null;
  let instructions: ((directory: string) => Promise<string>) | null = null;
  let serviceEnv: () => Record<string, string> = () => ({});
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshChain: Promise<void> = Promise.resolve();

  const applyGatewayAvailability = () => {
    setDbGatewayAvailability(availabilityFromRuntimeOptions(options));
  };

  applyGatewayAvailability();

  const scheduleRuntimeChange = () => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      refreshChain = refreshChain.then(async () => {
        await options.refreshManagedConfig();
        await stopGuestService(BUILTIN_CODEGRAPH_GUEST_ID);
        if (!options.isExternalOpenCode() && !options.skipOpenCodeStart()) {
          await options.restartOpenCode('codegraph-install');
        } else {
          const hint = codeGraphRestartHint({ external: options.isExternalOpenCode(), skipStart: options.skipOpenCodeStart() });
          if (hint && setGuestConfigurationNote(BUILTIN_CODEGRAPH_GUEST_ID, hint)) {
            options.broadcastUiEvent({ type: 'openchamber:guests-changed', properties: {} });
          }
        }
      }).catch((error) => {
        console.warn('[codegraph] applying the new runtime failed:', error);
      });
    }, 500);
    refreshTimer.unref?.();
  };

  const startServer = ({ instanceDir, rateGate, codeGraph: codeGraphDeps, worktreeLocation }: {
    instanceDir: string;
    rateGate: RateGateDeps;
    codeGraph: CodeGraphDeps;
    worktreeLocation: Parameters<typeof configureWorktreeLocationSettings>[0];
  }) => {
    applyGatewayAvailability();
    configureWorktreeLocationSettings(worktreeLocation);
    const rateGateRuntime = createServerRateGateRuntime({ ...rateGate, instanceDir });
    const wiring = createCodeGraphWiring({
      moduleDirectory: options.moduleDirectory,
      dataDirectory: options.dataDirectory,
      ...codeGraphDeps,
      onRuntimeChanged: async () => { scheduleRuntimeChange(); },
    });
    codeGraph = wiring;
    dbhubGateway = createDbhubGatewayRuntime({ instanceDir });
    instructions = createCodeGraphInstructions({}).text;
    serviceEnv = () => wiring.serviceEnv();
    return {
      rateGateRuntime,
      listManagedMcpServers: wiring.mcpServers,
      dbhubPluginEntries: async () => dbhubGateway ? dbhubGateway.pluginEntries() : [],
    };
  };

  const registerRoutes = (
    app: Application,
    pathModule: typeof import('node:path'),
    listConfiguredProjects: () => Promise<ReadonlyArray<{ path: string }>>,
  ) => {
    if (!codeGraph) return;
    registerCodeGraphProjectRoutes(codeGraph, app, { path: pathModule, listConfiguredProjects });
  };

  const registerDbhubRoutes = (app: Application, express: Pick<ExpressFactory, 'json'>, deps: DbhubGatewayRuntimeDeps): void => {
    dbhubGateway?.registerRoutes(app, express, deps);
  };

  const skipsBodyParsing = (request: { path?: string }): boolean => {
    const requestPath = (request.path ?? '').toLowerCase();
    return requestPath === '/api/db' || requestPath.startsWith('/api/db/');
  };

  const guestInstructions = <Base extends GuestInstructions>(base: Base): Base => {
    const original = base.forDirectory.bind(base);
    base.forDirectory = async (directory, guestIds) => {
      const entries = await original(directory, guestIds);
      const read = instructions;
      if (!directory || !read || !guestIds.has(BUILTIN_CODEGRAPH_GUEST_ID)) return entries;
      const text = await read(directory);
      if (!text) return entries;
      return withCodeGraphInstruction(entries, BUILTIN_CODEGRAPH_GUEST_ID, text);
    };
    return base;
  };

  const startIssueDispatch = (deps: IssueDispatchDeps) => {
    const dispatcher = createIssueDispatcher({ ...deps, logger: console });
    dispatcher.start();
  };

  return {
    startServer,
    registerRoutes,
    registerDbhubRoutes,
    guestInstructions,
    startIssueDispatch,
    skipsBodyParsing,
    serviceEnv: (guestId: string) => (guestId === BUILTIN_CODEGRAPH_GUEST_ID ? serviceEnv() : {}),
  };
};
