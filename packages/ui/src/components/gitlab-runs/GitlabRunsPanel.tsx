/**
 * The runs page entry point.
 *
 * Everything the page does now lives in the workbench: the list, the history,
 * the run detail and the confirmations. This module stays as the lazy import
 * MainLayout already knows, so the page can be loaded on demand.
 */
import * as React from 'react';

import { AutomationWorkbench } from './workbench/AutomationWorkbench';

export const GitlabRunsPanel: React.FC = () => <AutomationWorkbench />;
