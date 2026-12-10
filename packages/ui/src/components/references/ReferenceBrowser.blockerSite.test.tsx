import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import type { RuntimeAPIs, TrackerItemSummary } from '@/lib/api/types';
import type { ReferenceBrowser } from './useReferenceBrowser';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Element: browser.Element, HTMLElement: browser.HTMLElement, Node: browser.Node, Text: browser.Text,
  HTMLInputElement: browser.HTMLInputElement, SVGElement: browser.SVGElement,
  Event: browser.Event, CustomEvent: browser.CustomEvent, KeyboardEvent: browser.KeyboardEvent, MouseEvent: browser.MouseEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser), requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
globalThis.fetch = Object.assign(() => new Promise<Response>(() => {}), globalThis.fetch);

const PROVIDER = 'ext-jira';
const SITE = 'https://b.example.com';
const CONTAINER = 'team-eng';

const listedItem: TrackerItemSummary = {
  provider: PROVIDER,
  id: 'uuid-1',
  identifier: 'ENG-12',
  title: 'Broken login',
  url: `${SITE}/browse/ENG-12`,
  state: null,
  container: { id: CONTAINER, key: 'ENG', name: 'Engineering' },
  instance: SITE,
};

let root: Root;
let host: HTMLDivElement;
const reads: Array<{ provider: string; id: string; containerId?: string | null; instance?: string }> = [];

beforeEach(() => {
  localStorage.clear();
  reads.length = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await act(async () => { await Promise.resolve(); });
};

let currentBrowser: ReferenceBrowser | undefined;

const show = async () => {
  const [{ useReferenceBrowser }, { I18nProvider }, { RuntimeAPIContext }, { createWebAPIs }, { useTrackerRegistry }, { useTrackerAuthStore }, { linearLikeTrackerDescriptor }] = await Promise.all([
    import('./useReferenceBrowser'),
    import('@/lib/i18n'),
    import('@/contexts/runtimeAPIContext'),
    import('../../../../web/src/api/index'),
    import('@/lib/trackers/registry'),
    import('@/stores/useTrackerAuthStore'),
    import('@/lib/trackers/descriptor.fixture'),
  ]);
  const descriptor = { ...linearLikeTrackerDescriptor(), id: PROVIDER, name: 'Jira' };
  const registry = { ordered: [descriptor], byId: new Map([[descriptor.id, descriptor]]), status: 'ready' as const, holdsList: true };
  useTrackerRegistry.setState(registry);
  Object.assign(useTrackerRegistry.getInitialState(), registry);
  useTrackerAuthStore.setState({
    entries: { [PROVIDER]: { status: { connected: true, account: { id: 'u-1', name: 'Mona', current: true }, accounts: [] }, isLoading: false, hasChecked: true } },
  });

  const baseAPIs = createWebAPIs();
  const trackers = baseAPIs.trackers;
  if (!trackers) throw new Error('the web APIs serve trackers');
  const apis: RuntimeAPIs = {
    ...baseAPIs,
    trackers: {
      ...trackers,
      savedFilters: async () => ({ connected: true, filters: [] }),
      list: async () => ({ connected: true, items: [listedItem], cursor: null, hasMore: false }),
      get: async (provider, id, containerId, instance) => {
        reads.push({ provider, id, containerId, instance });
        return { connected: true, item: { ...listedItem, id: 'uuid-9', identifier: id } };
      },
    },
  };

  const Harness: React.FC = () => {
    currentBrowser = useReferenceBrowser({ source: `tracker:${PROVIDER}`, directory: null, isMobile: false, trackerContainerId: CONTAINER });
    return null;
  };

  currentBrowser = undefined;
  await act(async () => {
    root.render(
      <I18nProvider>
        <RuntimeAPIContext.Provider value={apis}><Harness /></RuntimeAPIContext.Provider>
      </I18nProvider>,
    );
  });
  await flush();
};

describe('a blocker identifier read from the tracker', () => {
  test('asks the previewed item\'s own site, not whichever account is active', async () => {
    await show();
    expect(currentBrowser).toBeDefined();
    await act(async () => { await currentBrowser?.openTrackerIdentifier('ENG-9'); });
    expect(reads).toEqual([{ provider: PROVIDER, id: 'ENG-9', containerId: CONTAINER, instance: SITE }]);
  });
});
