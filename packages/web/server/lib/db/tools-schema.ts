import { z } from 'zod';

import { normalizeDbTools, type DbToolsConfig } from './types.js';

export const toolsSchema = z.object({
  explainSql: z.boolean().optional(),
  healthCheck: z.boolean().optional(),
});

export const withTools = (tools: DbToolsConfig | undefined): { tools?: DbToolsConfig } => {
  const normalized = normalizeDbTools(tools);
  return normalized ? { tools: normalized } : {};
};
