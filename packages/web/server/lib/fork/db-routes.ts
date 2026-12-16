import type { Application } from '../shared/http-contracts.js';

import { registerDbSharedRoutes } from '../db/db-shared-routes.js';
import { registerDbTestRoutes, type DbRouteDependencies } from '../db/db-test-routes.js';

export const registerForkDbRoutes = (app: Application, dependencies: DbRouteDependencies) => {
  registerDbTestRoutes(app, dependencies);
  registerDbSharedRoutes(app);
};
