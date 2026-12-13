import type { Application } from '../shared/http-contracts.js';

import { registerForkDbRoutes } from './db-routes.js';
import { registerForkGitBranchComparisonRoutes } from './git-branch-comparison.js';

export const registerForkRoutes = (app: Application): void => {
  registerForkDbRoutes(app);
  registerForkGitBranchComparisonRoutes(app);
};
