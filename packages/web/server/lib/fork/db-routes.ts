import type { Application } from '../shared/http-contracts.js';

import { registerDbSharedRoutes } from '../db/db-shared-routes.js';
import { registerDbTestRoutes, type DbRouteDependencies } from '../db/db-test-routes.js';
import { registerDbV2Routes } from '../db/db-v2-routes.js';
import { registerDbRuntimeRoutes } from '../db/runtime-routes.js';

export const registerForkDbRoutes = (app: Application, dependencies: DbRouteDependencies) => {
  registerDbTestRoutes(app, dependencies);
  registerDbSharedRoutes(app);
  registerDbV2Routes(app, dependencies);
  registerDbRuntimeRoutes(app);
};
