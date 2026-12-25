import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createLocalTracker, LOCAL_TRACKER_DESCRIPTOR } from './tracker.js';
import { readIssue } from './files.js';

let root;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-track-')); });
const tracker = () => createLocalTracker({ listProjects: async () => [{ id: 'p1', path: root, label: 'P1' }] });

describe('descriptor', () => {
  it('is frozen and declares create/edit', () => {
    expect(Object.isFrozen(LOCAL_TRACKER_DESCRIPTOR)).toBe(true);
    expect(LOCAL_TRACKER_DESCRIPTOR.id).toBe('local');
    expect(LOCAL_TRACKER_DESCRIPTOR.capabilities.create).toBe(true);
    expect(LOCAL_TRACKER_DESCRIPTOR.capabilities.edit).toBe(true);
    // A local issue is a file, so deleting it is an unlink.
    expect(LOCAL_TRACKER_DESCRIPTOR.capabilities.delete).toBe(true);
    // Assignment is a name here, and the board writes it: no member list to
    // pick an id from.
    expect(LOCAL_TRACKER_DESCRIPTOR.capabilities.assignee).toBe(true);
    expect(LOCAL_TRACKER_DESCRIPTOR.authMethods).toEqual([]);
  });
});

describe('auth', () => {
  it('is always connected as Local', async () => {
    const t = await tracker();
    expect(await t.auth.status()).toEqual({ connected: true, account: { id: 'local', name: 'Local', user: null, current: true } });
    await expect(t.auth.start()).rejects.toThrow();
  });
});

describe('list/get/create/edit/updateState', () => {
  it('creates, lists, gets with description and comments, edits, moves state', async () => {
    const t = await tracker();
    const { item } = await t.create({ containerId: 'p1', title: 'First', description: 'Body', priority: 'high', labels: ['bug'] });
    expect(item.identifier).toBe('LOCAL-1');
    expect(item.url).toBe('https://openchamber.local/tracker/local/LOCAL-1');
    expect(item.container).toEqual({ id: 'p1', key: null, name: 'P1' });
    expect(item.priority).toBe('high');
    const listed = await t.list({ state: 'open' });
    expect(listed).toMatchObject({ connected: true, hasMore: false, cursor: null });
    expect(listed.items).toHaveLength(1);
    const detail = await t.get('LOCAL-1');
    expect(detail.item.description).toBe('Body');
    const edited = await t.edit({ id: 'LOCAL-1', title: 'Renamed', labels: ['a', 'b'] });
    expect(edited.item.title).toBe('Renamed');
    expect(edited.item.labels.map((l) => l.name)).toEqual(['a', 'b']);
    const moved = await t.updateState({ id: 'LOCAL-1', stateId: 'done' });
    expect(moved.item.state.category).toBe('done');
    const empty = await t.get('LOCAL-99');
    expect(empty).toEqual({ connected: true, item: null });
  });
  it('carries the feature slug and the derived blocked flag, and filters by feature', async () => {
    const dir = path.join(root, '.issues');
    fs.mkdirSync(dir);
    const raw = (n, title, { state = 'todo', feature = 'null', blockedBy = '[]' } = {}) => `---
identifier: LOCAL-${n}
title: ${title}
state: ${state}
priority: null
labels: []
assignee: null
createdAt: 2026-11-01T08:00:00Z
updatedAt: 2026-11-01T08:00:00Z
feature: ${feature}
blockedBy: ${blockedBy}
---

Body of ${title}.
`;
    fs.writeFileSync(path.join(dir, 'LOCAL-1-blocker.md'), raw(1, 'Blocker', { state: 'in-progress' }));
    fs.writeFileSync(path.join(dir, 'LOCAL-2-waits.md'), raw(2, 'Waits', { feature: 'login', blockedBy: '[LOCAL-1]' }));
    const t = await tracker();

    const { items } = await t.list({ state: 'all' });
    expect(items.find((i) => i.identifier === 'LOCAL-1')).toMatchObject({ feature: null, blockedBy: [], blocked: false });
    expect(items.find((i) => i.identifier === 'LOCAL-2')).toMatchObject({ feature: 'login', blockedBy: ['LOCAL-1'], blocked: true });
    expect((await t.list({ state: 'all', feature: 'login' })).items.map((i) => i.identifier)).toEqual(['LOCAL-2']);
    // The facets name every slug in the container, so the filter can switch
    // slugs without first being cleared.
    expect((await t.list({ state: 'all', feature: 'login' })).facets).toEqual({ feature: ['login'], assignee: [] });

    // Settling the blocker clears the flag on the next read, with no write to the waiting issue.
    await t.updateState({ id: 'LOCAL-1', stateId: 'done' });
    expect((await t.list({ state: 'all' })).items.find((i) => i.identifier === 'LOCAL-2').blocked).toBe(false);
    expect((await t.get('LOCAL-2')).item).toMatchObject({ feature: 'login', blocked: false });
  });
  it('writes the grouping slug and blockers from the form input', async () => {
    const t = await tracker();
    await t.create({ containerId: 'p1', title: 'Blocker' });
    const created = await t.create({ containerId: 'p1', title: 'Waits', feature: 'auth', blockedBy: ['LOCAL-1'] });
    expect(created.item).toMatchObject({ identifier: 'LOCAL-2', feature: 'auth', blockedBy: ['LOCAL-1'], blocked: true });
    // The form's clear actions: no slug, no blockers, in one write.
    const edited = await t.edit({ id: 'LOCAL-2', feature: null, blockedBy: [] });
    expect(edited.item).toMatchObject({ feature: null, blockedBy: [], blocked: false });
    expect(fs.readFileSync(path.join(root, '.issues', 'LOCAL-2-waits.md'), 'utf8')).toContain('blockedBy: []');
  });
  it('reads and writes the assignee as a name, and lists the names in use', async () => {
    const t = await tracker();
    const created = await t.create({ containerId: 'p1', title: 'Owned', assignee: 'Ada Lovelace' });
    // The contract's person shape, from the name alone: a local issue has no
    // member list to resolve an id or an avatar from.
    expect(created.item.assignee).toEqual({ name: 'Ada Lovelace', avatarUrl: null });
    expect((await t.get('LOCAL-1')).item.assignee).toEqual({ name: 'Ada Lovelace', avatarUrl: null });
    // The names in use, so the picker offers the spellings already there.
    expect((await t.list({ state: 'all' })).facets).toEqual({ feature: [], assignee: ['Ada Lovelace'] });

    const reassigned = await t.edit({ id: 'LOCAL-1', assignee: 'Grace' });
    expect(reassigned.item.assignee).toEqual({ name: 'Grace', avatarUrl: null });
    const cleared = await t.edit({ id: 'LOCAL-1', assignee: null });
    expect(cleared.item.assignee).toBeNull();
    expect((await t.list({ state: 'all' })).facets).toEqual({ feature: [], assignee: [] });
    // An edit that does not carry the field leaves it alone.
    await t.edit({ id: 'LOCAL-1', assignee: 'Grace' });
    expect((await t.edit({ id: 'LOCAL-1', title: 'Renamed' })).item.assignee).toEqual({ name: 'Grace', avatarUrl: null });
  });
  it('defaults priority to "low" and normalizes "none" to "low" on create and edit', async () => {
    const t = await tracker();
    const priorityOf = (parsed) => {
      const entry = parsed.fields.find(([key]) => key === 'priority');
      return entry ? entry[1] : null;
    };
    const { item } = await t.create({ containerId: 'p1', title: 'Unprioritized', description: null, priority: 'none', labels: [] });
    expect(item.priority).toBe('low');
    const dir = path.join(root, '.issues');
    expect(fs.readFileSync(path.join(dir, 'LOCAL-1-unprioritized.md'), 'utf8')).toContain('priority: low');
    expect(priorityOf(readIssue(dir, 'LOCAL-1-unprioritized.md'))).toBe('low');

    await t.edit({ id: 'LOCAL-1', priority: 'none' });
    expect(priorityOf(readIssue(dir, 'LOCAL-1-unprioritized.md'))).toBe('low');
  });
  it('names a comment author from the source its heading records', async () => {
    const t = await tracker();
    await t.create({ containerId: 'p1', title: 'Commented' });
    const file = path.join(root, '.issues', 'LOCAL-1-commented.md');
    fs.appendFileSync(file, '\n## Comments\n\n### 2026-11-01T12:00:00Z · session a1b2\n\nhello\n');
    const { item } = await t.get('LOCAL-1');
    expect(item.comments).toHaveLength(1);
    expect(item.comments[0].author).toEqual({ name: 'session a1b2', avatarUrl: null });
  });

  it('posts a user comment onto the issue file and returns the item carrying it', async () => {
    vi.useFakeTimers();
    try {
      const t = await tracker();
      vi.setSystemTime(new Date('2026-11-01T08:00:00Z'));
      const before = (await t.create({ containerId: 'p1', title: 'Needs a comment' })).item;
      vi.setSystemTime(new Date('2026-11-01T08:00:01Z'));
      const { item } = await t.comment({ id: 'LOCAL-1', body: '  Reproduced on my machine.  ', containerId: 'p1' });
      expect(item.comments).toHaveLength(1);
      expect(item.comments[0]).toMatchObject({ body: 'Reproduced on my machine.', author: { name: 'user', avatarUrl: null } });
      expect(item.updatedAt > before.updatedAt).toBe(true);
      // The next read sees the same file content, so the comment is not a
      // one-off of the answer.
      const reread = await t.get('LOCAL-1');
      expect(reread.item.comments).toHaveLength(1);
      expect(reread.item.comments[0].body).toBe('Reproduced on my machine.');
      await expect(t.comment({ id: 'LOCAL-99', body: 'x' })).rejects.toThrow('Unknown local issue');
      await expect(t.comment({ id: 'LOCAL-1', body: '   ' })).rejects.toThrow('comment is required');
    } finally {
      vi.useRealTimers();
    }
  });
  it('collapses newlines in title and labels to single lines', async () => {
    const t = await tracker();
    const { item } = await t.create({ containerId: 'p1', title: 'Broken\ntitle', description: 'Body', priority: null, labels: ['multi\nline'] });
    expect(item.title).toBe('Broken title');
    expect(item.labels.map((l) => l.name)).toEqual(['multi line']);
    // The file parsed and is served; a newline would have produced a
    // frontmatter line the parser rejects, skipping the file forever.
    const detail = await t.get('LOCAL-1');
    expect(detail.item.title).toBe('Broken title');
    expect(detail.item.labels.map((l) => l.name)).toEqual(['multi line']);
    const edited = await t.edit({ id: 'LOCAL-1', title: 'Renamed\nagain', labels: ['other\nlabel'] });
    expect(edited.item.title).toBe('Renamed again');
    expect(edited.item.labels.map((l) => l.name)).toEqual(['other label']);
  });
  it('handles multi-project containers and avoids collisions with container hints', async () => {
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-track-2-'));
    const multiTracker = createLocalTracker({
      listProjects: async () => [
        { id: 'p1', path: root, label: 'P1' },
        { id: 'p2', path: root2, label: 'P2' },
      ],
    });
    await multiTracker.create({ containerId: 'p1', title: 'Issue in P1' });
    await multiTracker.create({ containerId: 'p2', title: 'Issue in P2' });

    // Both projects have LOCAL-1
    const p1Item = await multiTracker.get('LOCAL-1', 'p1');
    const p2Item = await multiTracker.get('LOCAL-1', 'p2');
    expect(p1Item.item.title).toBe('Issue in P1');
    expect(p2Item.item.title).toBe('Issue in P2');

    // Update state with containerId
    await multiTracker.updateState({ id: 'LOCAL-1', stateId: 'done', containerId: 'p2' });
    expect((await multiTracker.get('LOCAL-1', 'p1')).item.state.id).toBe('todo');
    expect((await multiTracker.get('LOCAL-1', 'p2')).item.state.id).toBe('done');

    // Edit title renames the file in p2
    const edited = await multiTracker.edit({ id: 'LOCAL-1', title: 'Issue in P2 Renamed', containerId: 'p2' });
    expect(edited.item.title).toBe('Issue in P2 Renamed');
    expect(fs.existsSync(path.join(root2, '.issues', 'LOCAL-1-issue-in-p2.md'))).toBe(false);
    expect(fs.existsSync(path.join(root2, '.issues', 'LOCAL-1-issue-in-p2-renamed.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, '.issues', 'LOCAL-1-issue-in-p1.md'))).toBe(true);
  });
  it('returns connected:false-shaped UNSUPPORTED errors as user errors', async () => {
    const t = await tracker();
    await expect(t.create({ containerId: 'unknown', title: 'x' })).rejects.toThrow();
  });
});

describe('delete', () => {
  it('removes the file and stops it blocking the issues that waited on it', async () => {
    const t = await tracker();
    await t.create({ containerId: 'p1', title: 'Blocker' });
    await t.create({ containerId: 'p1', title: 'Waiting', blockedBy: ['LOCAL-1'] });
    expect((await t.get('LOCAL-2')).item.blocked).toBe(true);

    expect(await t.remove({ id: 'LOCAL-1', containerId: 'p1' })).toEqual({ connected: true, removed: true, identifier: 'LOCAL-1' });

    expect(fs.existsSync(path.join(root, '.issues', 'LOCAL-1-blocker.md'))).toBe(false);
    // Gone from the list, and no longer blocked: a missing file blocks nothing.
    expect((await t.list({ state: 'all' })).items.map((item) => item.identifier)).toEqual(['LOCAL-2']);
    expect((await t.get('LOCAL-2')).item.blocked).toBe(false);
  });

  it('rejects an identifier that is not there', async () => {
    const t = await tracker();
    await expect(t.remove({ id: 'LOCAL-9', containerId: 'p1' })).rejects.toThrow('Unknown local issue: LOCAL-9');
  });

  it('refuses a containerless remove when the number lives in several projects', async () => {
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-track-del-'));
    const multiTracker = createLocalTracker({
      listProjects: async () => [
        { id: 'p1', path: root, label: 'P1' },
        { id: 'p2', path: root2, label: 'P2' },
      ],
    });
    await multiTracker.create({ containerId: 'p1', title: 'Issue in P1' });
    await multiTracker.create({ containerId: 'p2', title: 'Issue in P2' });

    // No guess: the caller names the project, or the delete does not run.
    await expect(multiTracker.remove({ id: 'LOCAL-1' })).rejects.toThrow('exists in more than one project');
    expect(fs.existsSync(path.join(root, '.issues', 'LOCAL-1-issue-in-p1.md'))).toBe(true);
    expect(fs.existsSync(path.join(root2, '.issues', 'LOCAL-1-issue-in-p2.md'))).toBe(true);

    // With the container the right file goes, the other survives.
    await multiTracker.remove({ id: 'LOCAL-1', containerId: 'p2' });
    expect(fs.existsSync(path.join(root, '.issues', 'LOCAL-1-issue-in-p1.md'))).toBe(true);
    expect(fs.existsSync(path.join(root2, '.issues', 'LOCAL-1-issue-in-p2.md'))).toBe(false);
  });
});

describe('preferences and session status', () => {
  let dataDir;
  let previousDataDir;

  // Each test gets its own data dir: `t.preferences.set` persists into
  // `$OPENCHAMBER_DATA_DIR/local-tracker.json`, and one test's write must not
  // flip another test's preference. The package setup's dir is restored after.
  beforeEach(() => {
    previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-track-prefs-'));
    process.env.OPENCHAMBER_DATA_DIR = dataDir;
  });

  afterEach(() => {
    if (previousDataDir === undefined) {
      delete process.env.OPENCHAMBER_DATA_DIR;
    } else {
      process.env.OPENCHAMBER_DATA_DIR = previousDataDir;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('round-trips the sessionComments preference', async () => {
    const t = await tracker();
    expect(await t.preferences.get()).toEqual({ sessionComments: true });
    await t.preferences.set({ sessionComments: false });
    expect(await t.preferences.get()).toEqual({ sessionComments: false });
  });

  it('posts a started comment and dedupes a repeat of the same kind', async () => {
    const t = await tracker();
    await t.create({ containerId: 'p1', title: 'First', description: 'Body' });

    const result = await t.sessionStatus.post({
      kind: 'started',
      sessionId: 'ses_abc123',
      identifier: 'LOCAL-1',
      sessionOrigin: 'https://app.example.com',
    });
    expect(result).toEqual({ connected: true, posted: true });

    const detail = await t.get('LOCAL-1');
    expect(detail.item.comments).toHaveLength(1);
    expect(detail.item.comments[0].body).toBe('Session started — https://app.example.com');
    expect(detail.item.comments[0].createdAt).toBeTruthy();

    expect(await t.sessionStatus.post({ kind: 'started', sessionId: 'ses_abc123', identifier: 'LOCAL-1' }))
      .toEqual({ connected: true, posted: false, skipped: 'already-posted' });
    expect((await t.get('LOCAL-1')).item.comments).toHaveLength(1);
  });

  it('posts failure for a session the started post linked, without an identifier', async () => {
    const t = await tracker();
    await t.create({ containerId: 'p1', title: 'First', description: 'Body' });
    const longId = 'ses_longer-than-twelve-characters';

    await t.sessionStatus.post({ kind: 'started', sessionId: longId, identifier: 'LOCAL-1', sessionOrigin: 'https://app.example.com' });
    expect(await t.sessionStatus.post({ kind: 'failure', sessionId: longId }))
      .toEqual({ connected: true, posted: true });

    const detail = await t.get('LOCAL-1');
    // The origin the started post carried is recovered for the later event.
    expect(detail.item.comments[1].body).toBe('Session failed — https://app.example.com');
    const fileName = fs.readdirSync(path.join(root, '.issues')).find((name) => name.endsWith('.md'));
    const raw = fs.readFileSync(path.join(root, '.issues', fileName), 'utf8');
    // The heading names the session with a shortened id.
    expect(raw).toContain('· session ses_longer-t');
  });

  it('skips posting without an identifier and when session comments are off', async () => {
    const t = await tracker();
    await t.create({ containerId: 'p1', title: 'First', description: 'Body' });

    expect(await t.sessionStatus.post({ kind: 'started', sessionId: 'ses_1' }))
      .toEqual({ connected: true, posted: false, skipped: 'no-identifier' });

    await t.preferences.set({ sessionComments: false });
    expect(await t.sessionStatus.post({ kind: 'started', sessionId: 'ses_1', identifier: 'LOCAL-1' }))
      .toEqual({ connected: true, posted: false, skipped: 'no-identifier' });
    expect((await t.get('LOCAL-1')).item.comments).toHaveLength(0);
  });

  it('caps in-memory posted-status markers at 500 with FIFO eviction', async () => {
    const t = await tracker();
    await t.create({ containerId: 'p1', title: 'First', description: 'Body' });
    await t.create({ containerId: 'p1', title: 'Second', description: 'Body' });

    const first = 'ses-0000';
    await t.sessionStatus.post({ kind: 'started', sessionId: first, identifier: 'LOCAL-1' });
    expect(await t.sessionStatus.post({ kind: 'started', sessionId: first, identifier: 'LOCAL-1' }))
      .toEqual({ connected: true, posted: false, skipped: 'already-posted' });

    // Push the map past the cap: the oldest marker (the first session) drops.
    for (let i = 1; i <= 500; i += 1) {
      await t.sessionStatus.post({ kind: 'started', sessionId: `ses-${String(i).padStart(4, '0')}`, identifier: 'LOCAL-2' });
    }

    // Evicted: the same post appends a second comment instead of deduping.
    expect(await t.sessionStatus.post({ kind: 'started', sessionId: first, identifier: 'LOCAL-1' }))
      .toEqual({ connected: true, posted: true });
    // Newest marker still present and still dedupes.
    expect(await t.sessionStatus.post({ kind: 'started', sessionId: 'ses-0500', identifier: 'LOCAL-2' }))
      .toEqual({ connected: true, posted: false, skipped: 'already-posted' });
    expect((await t.get('LOCAL-1')).item.comments).toHaveLength(2);
  });

  it('coalesces two concurrent posts of the same session and kind into one comment', async () => {
    const t = await tracker();
    await t.create({ containerId: 'p1', title: 'First', description: 'Body' });

    const [first, second] = await Promise.all([
      t.sessionStatus.post({ kind: 'started', sessionId: 'ses_abc123', identifier: 'LOCAL-1' }),
      t.sessionStatus.post({ kind: 'started', sessionId: 'ses_abc123', identifier: 'LOCAL-1' }),
    ]);
    // Both callers share the one in-flight post, like Linear's inflight map.
    expect(first).toEqual({ connected: true, posted: true });
    expect(second).toEqual({ connected: true, posted: true });
    expect((await t.get('LOCAL-1')).item.comments).toHaveLength(1);
  });

  it('wires a runtime that posts completed through sessionStatus.post', async () => {
    const t = await tracker();
    await t.create({ containerId: 'p1', title: 'First', description: 'Body' });
    await t.sessionStatus.post({ kind: 'started', sessionId: 'ses_1', identifier: 'LOCAL-1' });

    const runtime = t.sessionStatus.createRuntime();
    runtime.processPayload({ type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'idle' } } });
    await vi.waitFor(async () => {
      const detail = await t.get('LOCAL-1');
      expect(detail.item.comments.map((comment) => comment.body)).toContain('Session completed');
    });
    runtime.stop();
  });
});

describe('states and matchUrl', () => {
  it('returns the six fixed states with positions', async () => {
    const t = await tracker();
    const { states } = await t.states('p1');
    expect(states.map((s) => s.id)).toEqual(['triage', 'backlog', 'todo', 'in-progress', 'done', 'canceled']);
    expect(states.map((s) => s.position)).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it('matches issue URLs like the Linear rules', async () => {
    const t = await tracker();
    expect(t.matchUrl('https://openchamber.local/tracker/local/LOCAL-3')).toEqual({ identifier: 'LOCAL-3' });
    expect(t.matchUrl('http://www.openchamber.local/tracker/local/LOCAL-3/')).toEqual({ identifier: 'LOCAL-3' });
    expect(t.matchUrl('https://evil.example/tracker/local/LOCAL-3')).toBeNull();
  });
});
