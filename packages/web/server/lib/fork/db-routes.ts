import type { Application } from '../shared/http-contracts.js';

import { registerDbSharedRoutes } from '../db/db-shared-routes.js';
import { registerDbTestRoutes } from '../db/db-test-routes.js';

export const registerForkDbRoutes = (app: Application) => {
  registerDbTestRoutes(app);
  registerDbSharedRoutes(app);
};
