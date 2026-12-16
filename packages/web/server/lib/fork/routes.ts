import type { Application } from '../shared/http-contracts.js';
import type { DbRouteDependencies } from '../db/db-test-routes.js';

import { registerForkDbRoutes } from './db-routes.js';
import { registerForkGitBranchComparisonRoutes } from './git-branch-comparison.js';

export const registerForkRoutes = (app: Application, dependencies: DbRouteDependencies): void => {
  registerForkDbRoutes(app, dependencies);
  registerForkGitBranchComparisonRoutes(app);
};
