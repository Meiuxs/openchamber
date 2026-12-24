import { describe, expect, it } from 'vitest';

import {
  createRateGateRuntime,
  FAILOVER_CARRY_TTL_MS,
  MAX_OWNER_HOLD_MS,
  OWNER_LEASE_TTL_MS,
  WAITER_POLL_MS,
  WAITING_TTL_MS,
} from './runtime.js';

const CONFIG = { requests: 2, windowMinutes: 10, gateways: ['http://gw.corp'] };

const setup = (config = CONFIG, overrides = {}) => {
  let current = 1_000_000;
  const deps = {
    instanceDir: '/tmp/rate-gate-priority-test',
    fs: { mkdir: async () => {}, writeFile: async () => {} },
    path: { join: (...parts) => parts.join('/') },
    readSettings: async () => ({}),
    readPolicy: () => config,
    resolveAccount: async (providerID) => ({ key: `credential:${providerID}`, label: providerID }),
    resolveProviderBaseUrl: () => 'http://gw.corp/v1',
    authorizeRequest: () => true,
    isPluginSupported: async () => true,
    now: () => current,
    ...overrides,
  };
  return {
    runtime: createRateGateRuntime(deps),
    deps,
    advance: (ms) => { current += ms; },
    at: () => current,
  };
};

const body = (overrides = {}) => ({
  providerID: 'intranet',
  modelID: 'm',
  kind: 'primary',
  url: 'http://gw.corp/v1/chat',
  sessionID: 's1',
  ...overrides,
});

const keepAliveUntil = async (runtime, advance, sessionIDs, totalMs) => {
  let elapsed = 0;
  while (elapsed < totalMs) {
    const step = Math.min(30_000, totalMs - elapsed);
    advance(step);
    elapsed += step;
    for (const sessionID of sessionIDs) {
      await runtime.heartbeat({ sessionID });
    }
  }
};

describe('session owner lease and reserved slots', () => {
  it('reserves the account for the owner while another session still sees quota left', async () => {
    const { runtime } = await setup({ requests: 3, windowMinutes: 10, gateways: ['http://gw.corp'] });
    expect(await runtime.acquire(body({ sessionID: 'owner' }))).toMatchObject({ action: 'pass', owner: true });
    const other = await runtime.acquire(body({ sessionID: 'other' }));
    expect(other).toMatchObject({ action: 'wait', owner: false, priority: true, position: 1 });
    expect((await runtime.status()).accounts[0]).toMatchObject({
      remaining: 2,
      owner: { sessionId: 'owner', kind: 'primary' },
    });

    // The owner keeps spending its reserved quota without waiting behind others.
    expect(await runtime.acquire(body({ sessionID: 'owner' }))).toMatchObject({ action: 'pass', owner: true });
    expect(await runtime.acquire(body({ sessionID: 'owner' }))).toMatchObject({ action: 'pass', owner: true });
    expect(await runtime.acquire(body({ sessionID: 'owner' }))).toMatchObject({ action: 'wait', owner: true });
  });

  it('lets an owner be the only session admitted while its lease is live', async () => {
    const { runtime, advance } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'owner' }));
    for (let index = 0; index < 4; index += 1) {
      advance(1_000);
      expect((await runtime.acquire(body({ sessionID: `waiter${index}` }))).action).toBe('wait');
    }
    expect((await runtime.acquire(body({ sessionID: 'owner' }))).action).toBe('pass');
    expect((await runtime.status()).accounts[0]).toMatchObject({
      remaining: 3,
      waiting: [
        { sessionId: 'waiter0', position: 1, priority: true, owner: false },
        { sessionId: 'waiter1', position: 2, priority: true, owner: false },
        { sessionId: 'waiter2', position: 3, priority: true, owner: false },
        { sessionId: 'waiter3', position: 4, priority: true, owner: false },
      ],
    });
  });

  it('reclaims an expired owner lease through TTL and promotes the oldest waiter', async () => {
    const { runtime, advance } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] }, { ownerLeaseTtlMs: 10_000 });
    await runtime.acquire(body({ sessionID: 'owner' }));
    await runtime.acquire(body({ sessionID: 'first' }));
    await runtime.acquire(body({ sessionID: 'second' }));
    advance(9_999);
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('owner');
    advance(1);
    const status = await runtime.status();
    expect(status.accounts[0].owner.sessionId).toBe('first');
    expect(status.accounts[0].waiting.map((entry) => entry.sessionId)).toEqual(['first', 'second']);
    expect((await runtime.acquire(body({ sessionID: 'first' }))).action).toBe('pass');
    expect((await runtime.acquire(body({ sessionID: 'second' }))).action).toBe('wait');
  });

  it('renews the owner lease with heartbeat and expires an abandoned owner without one', async () => {
    const { runtime, advance } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'owner' }));
    await runtime.acquire(body({ sessionID: 'waiter' }));
    for (let index = 0; index < 5; index += 1) {
      advance(30_000);
      expect(await runtime.heartbeat({ sessionID: 'owner' })).toMatchObject({ ok: true, owner: true });
      await runtime.heartbeat({ sessionID: 'waiter' });
    }
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('owner');

    advance(60_000);
    await runtime.heartbeat({ sessionID: 'waiter' });
    advance(OWNER_LEASE_TTL_MS - 20_000 + 1);
    const status = await runtime.status();
    expect(status.accounts[0].owner.sessionId).toBe('waiter');
  });

  it('expires a waiting session that stops asking while its owner keeps its lease alive', async () => {
    const { runtime, advance } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'owner' }));
    await runtime.acquire(body({ sessionID: 'quiet' }));
    expect((await runtime.status()).accounts[0].waiting).toHaveLength(1);
    for (let elapsed = 0; elapsed < WAITING_TTL_MS + 10_000; elapsed += 15_000) {
      advance(15_000);
      await runtime.heartbeat({ sessionID: 'owner' });
    }
    expect((await runtime.status()).accounts[0].waiting).toEqual([]);
  });
});

describe('priority kinds and auxiliary requests', () => {
  it('does not give title or generate requests the reserved owner lease', async () => {
    const { runtime } = await setup({ requests: 3, windowMinutes: 10, gateways: ['http://gw.corp'] });
    expect(await runtime.acquire(body({ sessionID: 'title-session', kind: 'title' }))).toMatchObject({
      action: 'pass',
      owner: false,
      priority: false,
    });
    expect((await runtime.status()).accounts[0].owner).toBeNull();

    expect(await runtime.acquire(body({ sessionID: 'gen-session', kind: 'generate' }))).toMatchObject({
      action: 'pass',
      owner: false,
      priority: false,
    });
    expect((await runtime.status()).accounts[0].owner).toBeNull();
  });

  it('keeps auxiliary requests behind an active primary owner instead of letting them take a slot', async () => {
    const { runtime } = await setup({ requests: 3, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'main', kind: 'primary' }));
    const title = await runtime.acquire(body({ sessionID: 'other', kind: 'title' }));
    expect(title).toMatchObject({ action: 'wait', owner: false, priority: false });
    expect((await runtime.acquire(body({ sessionID: 'other', kind: 'primary' }))).action).toBe('wait');
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('main');
  });

  it('promotes a waiting primary request ahead of an auxiliary request and treats compaction as priority', async () => {
    const { runtime } = await setup({ requests: 1, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'main', kind: 'primary' }));
    await runtime.acquire(body({ sessionID: 'aux', kind: 'title' }));
    await runtime.acquire(body({ sessionID: 'child', kind: 'compaction' }));
    await runtime.release({ sessionID: 'main' });
    const status = await runtime.status();
    expect(status.accounts[0].owner.sessionId).toBe('child');
    expect(status.accounts[0].owner.kind).toBe('compaction');
    expect((await runtime.acquire(body({ sessionID: 'child', kind: 'compaction' }))).action).toBe('wait');
  });

  it('lets an auxiliary request use quota when no session holds the account', async () => {
    const { runtime } = await setup({ requests: 3, windowMinutes: 10, gateways: ['http://gw.corp'] });
    expect(await runtime.acquire(body({ sessionID: 'aux', kind: 'generate' }))).toMatchObject({
      action: 'pass',
      gated: true,
      owner: false,
    });
    expect((await runtime.status()).accounts[0]).toMatchObject({ used: 1, remaining: 2, owner: null });
  });
});

describe('429 cooldown and failover priority', () => {
  it('keeps the owner lease during a 429 cooldown and lets the owner recover first', async () => {
    const { runtime, advance, at } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'owner' }));
    await runtime.acquire(body({ sessionID: 'waiter' }));
    await runtime.report({
      providerID: 'intranet',
      sessionID: 'owner',
      accountKey: 'credential:intranet',
      status: 429,
      retryAfterMs: 120_000,
    });
    advance(30_000);
    expect((await runtime.acquire(body({ sessionID: 'waiter' }))).action).toBe('wait');
    expect((await runtime.status()).accounts[0].owner).toMatchObject({
      sessionId: 'owner',
      leaseUntil: expect.any(Number),
    });
    advance(90_000);
    expect((await runtime.acquire(body({ sessionID: 'owner' }))).action).toBe('pass');
    expect((await runtime.acquire(body({ sessionID: 'waiter' }))).action).toBe('wait');
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('owner');
    expect((await runtime.status()).accounts[0].owner.holdUntil).toBe(at() + MAX_OWNER_HOLD_MS);
  });

  it('extends the owner lease past a cooldown longer than the lease TTL', async () => {
    const { runtime, advance } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'owner' }));
    await runtime.report({
      providerID: 'intranet',
      sessionID: 'owner',
      accountKey: 'credential:intranet',
      status: 429,
      retryAfterMs: 5 * 60_000,
    });
    advance(OWNER_LEASE_TTL_MS + 1_000);
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('owner');
    advance(5 * 60_000 - OWNER_LEASE_TTL_MS - 1_000);
    expect((await runtime.acquire(body({ sessionID: 'owner' }))).action).toBe('pass');
  });

  it('releases the old account and carries priority to the new account after a failover move', async () => {
    const { runtime, advance } = await setup({ requests: 1, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'moving', providerID: 'first' }));
    await runtime.acquire(body({ sessionID: 'older', providerID: 'first' }));
    await runtime.acquire(body({ sessionID: 'blocker', providerID: 'second' }));

    runtime.noteFailoverMove({
      sessionID: 'moving',
      kind: 'account',
      providerID: 'first',
      credentialID: 'credential:second',
      resetAt: 1_000_000 + 60_000,
    });
    const moved = (await runtime.status()).accounts.find((account) => account.key === 'credential:first');
    expect(moved.owner.sessionId).toBe('older');

    const acquired = await runtime.acquire(body({ sessionID: 'moving', providerID: 'second' }));
    expect(acquired).toMatchObject({ action: 'wait', owner: true, priority: true });
    expect((await runtime.status()).accounts.find((account) => account.key === 'credential:second').owner.sessionId).toBe('moving');
  });

  it('stops carrying priority after the failover carry window expires', async () => {
    const { runtime, advance } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'mover', providerID: 'first' }));
    await runtime.acquire(body({ sessionID: 'blocker', providerID: 'second' }));
    runtime.noteFailoverMove({ sessionID: 'mover', kind: 'account', providerID: 'first', credentialID: 'credential:second' });
    advance(FAILOVER_CARRY_TTL_MS + 1);
    await runtime.heartbeat({ sessionID: 'blocker' });
    expect(await runtime.acquire(body({ sessionID: 'mover', providerID: 'second' }))).toMatchObject({
      action: 'wait',
      owner: false,
    });
    expect((await runtime.status()).accounts.find((account) => account.key === 'credential:second').owner.sessionId).toBe('blocker');
  });

  it('carries priority for a lineage when a model failover switches to another provider', async () => {
    const { runtime } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'mover', providerID: 'first' }));
    await runtime.acquire(body({ sessionID: 'blocker', providerID: 'second' }));
    runtime.noteFailoverMove({
      sessionID: 'mover',
      kind: 'model',
      providerID: 'first',
      modelID: 'old',
      toProviderID: 'second',
      toModelID: 'new',
    });
    expect((await runtime.status()).accounts.find((account) => account.key === 'credential:first').owner).toBeNull();
    expect((await runtime.acquire(body({ sessionID: 'mover', providerID: 'second' }))).action).toBe('pass');
    expect((await runtime.status()).accounts.find((account) => account.key === 'credential:second').owner.sessionId).toBe('mover');
  });
});

describe('fairness, release and lineage', () => {
  it('yields after the maximum owner hold to the oldest waiter from another lineage', async () => {
    const { runtime, advance, at } = await setup({ requests: 10, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'long-owner' }));
    await runtime.acquire(body({ sessionID: 'first-waiter' }));
    await runtime.acquire(body({ sessionID: 'second-waiter' }));
    await keepAliveUntil(runtime, advance, ['long-owner', 'first-waiter', 'second-waiter'], MAX_OWNER_HOLD_MS - 1);
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('long-owner');
    advance(1);
    const status = await runtime.status();
    expect(status.accounts[0].owner.sessionId).toBe('first-waiter');
    expect(status.accounts[0].owner.acquiredAt).toBe(at());
    expect(status.accounts[0].owner.holdUntil).toBe(at() + MAX_OWNER_HOLD_MS);
  });

  it('lets another lineage auxiliary waiter through after the hold cap without giving it the owner lease', async () => {
    const { runtime, advance } = await setup({ requests: 1, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'long-owner' }));
    await runtime.acquire(body({ sessionID: 'long-owner', requestKey: 'retry' }));
    await runtime.acquire(body({ sessionID: 'other', kind: 'title' }));
    await keepAliveUntil(runtime, advance, ['long-owner', 'other'], MAX_OWNER_HOLD_MS);

    const yielded = await runtime.status();
    expect(yielded.accounts[0].owner).toBeNull();
    expect(yielded.accounts[0].waiting).toMatchObject([
      { sessionId: 'other', kind: 'title', position: 1, priority: false },
      { sessionId: 'long-owner', requestKey: 'retry', position: 2, priority: true },
    ]);
    expect(await runtime.acquire(body({ sessionID: 'other', kind: 'title' }))).toMatchObject({
      action: 'pass',
      gated: true,
      owner: false,
      priority: false,
    });
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('long-owner');
  });

  it('skips a same-lineage waiter and yields to another lineage oldest waiter', async () => {
    const { runtime, advance } = await setup({ requests: 1, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'parent' }));
    await runtime.acquire(body({ sessionID: 'child', parentID: 'parent' }));
    await runtime.acquire(body({ sessionID: 'stranger' }));
    await keepAliveUntil(runtime, advance, ['parent', 'child', 'stranger'], MAX_OWNER_HOLD_MS);
    const status = await runtime.status();
    expect(status.accounts[0].owner.sessionId).toBe('stranger');
    expect(status.accounts[0].waiting).toMatchObject([
      { sessionId: 'child', priority: true, owner: false },
      { sessionId: 'stranger', priority: true, owner: true },
    ]);
  });

  it('keeps a lineage owner from being yielded to its own child while quota remains', async () => {
    const { runtime } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'parent' }));
    expect(await runtime.acquire(body({ sessionID: 'child', parentID: 'parent' }))).toMatchObject({
      action: 'pass',
      owner: true,
    });
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('parent');
  });

  it('shares the owner lease across parent and child sessions and releases them independently', async () => {
    const { runtime } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'parent' }));
    expect(await runtime.acquire(body({ sessionID: 'child', parentID: 'parent' }))).toMatchObject({
      action: 'pass',
      owner: true,
    });
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('parent');
    await runtime.release({ sessionID: 'parent' });
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('child');
    await runtime.release({ sessionID: 'child' });
    expect((await runtime.status()).accounts[0].owner).toBeNull();
  });

  it('defaults a child session without parent info to its own lineage without deadlocking the queue', async () => {
    const { runtime, advance } = await setup({ requests: 10, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'parent' }));
    await runtime.acquire(body({ sessionID: 'orphan' }));
    await keepAliveUntil(runtime, advance, ['parent', 'orphan'], MAX_OWNER_HOLD_MS);
    const status = await runtime.status();
    expect(status.accounts[0].owner.sessionId).toBe('orphan');
    expect((await runtime.acquire(body({ sessionID: 'orphan' }))).action).toBe('pass');
  });

  it('releases an owner and promotes the next waiter on idle, failure or cancellation', async () => {
    const { runtime } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'owner' }));
    await runtime.acquire(body({ sessionID: 'next' }));
    await runtime.acquire(body({ sessionID: 'last' }));
    await runtime.release({ sessionID: 'owner' });
    let status = await runtime.status();
    expect(status.accounts[0].owner.sessionId).toBe('next');
    expect(status.accounts[0].waiting.map((entry) => entry.sessionId)).toEqual(['next', 'last']);

    await runtime.release({ sessionID: 'next', requestKey: 'nonexistent' });
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('next');
    await runtime.release({ sessionID: 'next' });
    status = await runtime.status();
    expect(status.accounts[0].owner.sessionId).toBe('last');
    await runtime.release({ sessionID: 'last' });
    expect((await runtime.status()).accounts[0].owner).toBeNull();
  });

  it('keeps concurrent requests from the same session distinct by request key', async () => {
    const { runtime } = await setup({ requests: 1, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'owner' }));
    const first = await runtime.acquire(body({ sessionID: 'owner', requestKey: 'req-1' }));
    const second = await runtime.acquire(body({ sessionID: 'owner', requestKey: 'req-2' }));
    expect(first).toMatchObject({ action: 'wait', owner: true, position: 1 });
    expect(second).toMatchObject({ action: 'wait', owner: true, position: 2 });
    expect((await runtime.status()).accounts[0].waiting).toMatchObject([
      { sessionId: 'owner', requestKey: 'req-1', position: 1, owner: true },
      { sessionId: 'owner', requestKey: 'req-2', position: 2, owner: true },
    ]);
    await runtime.release({ sessionID: 'owner', requestKey: 'req-1' });
    expect((await runtime.status()).accounts[0].waiting).toMatchObject([
      { sessionId: 'owner', requestKey: 'req-2', position: 1, owner: true },
    ]);
    expect((await runtime.acquire(body({ sessionID: 'owner', requestKey: 'req-2' }))).position).toBe(1);
    expect((await runtime.status()).accounts[0].owner).not.toBeNull();
  });

  it('hands the owner lease to another active lineage member when the owner request finishes', async () => {
    const { runtime } = await setup({ requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'parent' }));
    await runtime.acquire(body({ sessionID: 'child', parentID: 'parent' }));
    await runtime.heartbeat({ sessionID: 'child', parentID: 'parent' });
    await runtime.release({ sessionID: 'parent' });
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('child');
  });
});

describe('heartbeat and release routes', () => {
  it('requires the plugin token for heartbeat and release before changing state', async () => {
    const express = (await import('express')).default;
    const request = (await import('supertest')).default;
    const gatedApp = express();
    gatedApp.use(express.json());
    const { runtime: gated } = await setup(CONFIG, { authorizeRequest: (req) => req.headers.authorization === 'Bearer plugin' });
    gated.registerRoutes(gatedApp, express);

    await request(gatedApp)
      .post('/api/rate-gate/heartbeat')
      .send({ sessionID: 's1' })
      .expect(401);
    await request(gatedApp)
      .post('/api/rate-gate/release')
      .send({ sessionID: 's1' })
      .expect(401);
    await request(gatedApp)
      .post('/api/rate-gate/heartbeat')
      .set('authorization', 'Bearer session')
      .send({ sessionID: 's1' })
      .expect(401);
    await request(gatedApp)
      .post('/api/rate-gate/release')
      .set('authorization', 'Bearer session')
      .send({ sessionID: 's1' })
      .expect(401);

    await request(gatedApp)
      .post('/api/rate-gate/acquire')
      .set('authorization', 'Bearer plugin')
      .send(body({ sessionID: 's1' }))
      .expect(200);
    const heartbeat = await request(gatedApp)
      .post('/api/rate-gate/heartbeat')
      .set('authorization', 'Bearer plugin')
      .send({ sessionID: 's1' })
      .expect(200);
    expect(heartbeat.body).toMatchObject({ ok: true, owner: true });
    await request(gatedApp)
      .post('/api/rate-gate/release')
      .set('authorization', 'Bearer plugin')
      .send({ sessionID: 's1' })
      .expect(200);
    expect((await gated.status()).accounts[0].owner).toBeNull();
  });

  it('rejects invalid heartbeat and release payloads', async () => {
    const express = (await import('express')).default;
    const request = (await import('supertest')).default;
    const app = express();
    app.use(express.json());
    const { runtime } = await setup(CONFIG, { authorizeRequest: () => true });
    runtime.registerRoutes(app, express);
    await request(app).post('/api/rate-gate/heartbeat').send({}).expect(400);
    await request(app).post('/api/rate-gate/release').send({ sessionID: '' }).expect(400);
  });

  it('exposes owner and waiting priority fields while keeping existing status fields', async () => {
    const { runtime } = await setup({ requests: 3, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'owner' }));
    await runtime.acquire(body({ sessionID: 'waiter', requestKey: 'k1' }));
    const status = await runtime.status();
    expect(status).toMatchObject({
      enabled: true,
      requests: 3,
      windowMinutes: 10,
      accounts: [{
        key: 'credential:intranet',
        providerIds: ['intranet'],
        used: 1,
        remaining: 2,
        limitedUntil: null,
        authoritative: false,
        owner: { sessionId: 'owner', kind: 'primary' },
        waiting: [{ sessionId: 'waiter', kind: 'primary', requestKey: 'k1', position: 1, priority: true, owner: false }],
      }],
    });
    expect((await runtime.status()).accounts[0].owner).toMatchObject({
      acquiredAt: 1_000_000,
      leaseUntil: 1_000_000 + OWNER_LEASE_TTL_MS,
      holdUntil: 1_000_000 + MAX_OWNER_HOLD_MS,
    });
  });
});

describe('waiter polling and stagger', () => {
  it('bounds a non-owner wake-up by the lease, fairness window and waiter poll interval', async () => {
    const { runtime, at } = await setup({ requests: 3, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'owner' }));
    const first = await runtime.acquire(body({ sessionID: 'waiter1' }));
    const second = await runtime.acquire(body({ sessionID: 'waiter2' }));
    expect(first.retryAt).toBe(at() + WAITER_POLL_MS);
    expect(second.retryAt).toBe(at() + WAITER_POLL_MS + 250);
  });
});

describe('failover, merge and scope regressions', () => {
  it('consumes carried priority only on the target credential', async () => {
    let account = { key: 'credential:a', label: 'A', credentialID: 'a' };
    const { runtime, at } = await setup(
      { requests: 2, windowMinutes: 10, gateways: ['http://gw.corp'] },
      { resolveAccount: async () => account },
    );
    await runtime.acquire(body({ sessionID: 's1' }));
    await runtime.acquire(body({ sessionID: 's2' }));
    await runtime.noteFailoverMove({
      sessionID: 's2',
      kind: 'account',
      providerID: 'intranet',
      credentialID: 'b',
      resetAt: at() + 120_000,
    });

    // Still resolving the old account: the carry must stay pending, and s1's
    // owner lease on the old account must not be replaced.
    const wrong = await runtime.acquire(body({ sessionID: 's2' }));
    expect(wrong).toMatchObject({ action: 'wait', accountKey: 'credential:a', owner: false });
    expect((await runtime.status()).accounts[0].owner.sessionId).toBe('s1');

    account = { key: 'credential:b', label: 'B', credentialID: 'b' };
    const target = await runtime.acquire(body({ sessionID: 's2' }));
    expect(target).toMatchObject({ action: 'pass', accountKey: 'credential:b', owner: true });
    const targetState = (await runtime.status()).accounts.find((entry) => entry.key === 'credential:b');
    expect(targetState.owner.sessionId).toBe('s2');
  });

  it('keeps model failover release inside the source provider and leaves the target provider owner alone', async () => {
    const { runtime } = await setup(
      { requests: 3, windowMinutes: 10, gateways: ['http://gw.corp'] },
      { resolveAccount: async (providerID) => ({ key: `credential:${providerID}`, label: providerID }) },
    );
    await runtime.acquire(body({ providerID: 'p1', sessionID: 'owner' }));
    await runtime.acquire(body({ providerID: 'p1', sessionID: 'waiter' }));
    await runtime.acquire(body({ providerID: 'p2', sessionID: 'target-owner' }));

    await runtime.noteFailoverMove({
      sessionID: 'waiter',
      kind: 'model',
      providerID: 'p1',
      modelID: 'm',
      toProviderID: 'p2',
      toModelID: 'm2',
    });

    const accounts = (await runtime.status()).accounts;
    const source = accounts.find((entry) => entry.key === 'credential:p1');
    const target = accounts.find((entry) => entry.key === 'credential:p2');
    expect(source).toMatchObject({ owner: { sessionId: 'owner' }, waiting: [] });
    expect(target).toMatchObject({ used: 1, owner: { sessionId: 'target-owner' }, waiting: [] });
  });

  it('scopes heartbeat and release to the provider when one is named', async () => {
    const { runtime, advance } = await setup(
      { requests: 3, windowMinutes: 10, gateways: ['http://gw.corp'] },
      { resolveAccount: async (providerID) => ({ key: `credential:${providerID}`, label: providerID }) },
    );
    await runtime.acquire(body({ providerID: 'p1', sessionID: 'same' }));
    await runtime.acquire(body({ providerID: 'p2', sessionID: 'same' }));
    advance(30_000);
    await runtime.heartbeat({ sessionID: 'same', providerID: 'p2' });

    let accounts = (await runtime.status()).accounts;
    expect(accounts.find((entry) => entry.key === 'credential:p1').owner.leaseUntil).toBe(1_090_000);
    expect(accounts.find((entry) => entry.key === 'credential:p2').owner.leaseUntil).toBe(1_120_000);

    await runtime.release({ sessionID: 'same', providerID: 'p1' });
    accounts = (await runtime.status()).accounts;
    expect(accounts.find((entry) => entry.key === 'credential:p1').owner).toBeNull();
    expect(accounts.find((entry) => entry.key === 'credential:p2').owner).toMatchObject({ sessionId: 'same' });

    // An unnamed provider stays the session-wide idle release across providers.
    await runtime.release({ sessionID: 'same' });
    expect((await runtime.status()).accounts.every((entry) => entry.owner === null)).toBe(true);
  });

  it('renews only the active account state when a heartbeat names a shared provider', async () => {
    let account = { key: 'credential:a', label: 'A', credentialID: 'a' };
    const { runtime, advance } = await setup(
      { requests: 5, windowMinutes: 10, gateways: ['http://gw.corp'] },
      { resolveAccount: async () => account },
    );
    await runtime.acquire(body({ providerID: 'shared', sessionID: 's1' }));
    account = { key: 'credential:b', label: 'B', credentialID: 'b' };
    await runtime.acquire(body({ providerID: 'shared', sessionID: 's1' }));
    advance(30_000);
    await runtime.heartbeat({ sessionID: 's1', providerID: 'shared' });

    const accounts = (await runtime.status()).accounts;
    expect(accounts.find((entry) => entry.key === 'credential:a').owner.leaseUntil).toBe(1_090_000);
    expect(accounts.find((entry) => entry.key === 'credential:b').owner.leaseUntil).toBe(1_120_000);
  });

  it('excludes a stored API-key target state from the failover fallback release', async () => {
    let account = { key: 'key:target-hash', label: 'Target', credentialID: 'stored-target' };
    const { runtime } = await setup(
      { requests: 10, windowMinutes: 10, gateways: ['http://gw.corp'] },
      { resolveAccount: async () => account, resolveCredentialAccount: async () => account },
    );
    await runtime.acquire(body({ sessionID: 'parent' }));
    await runtime.acquire(body({ sessionID: 'child', parentID: 'parent' }));

    account = { key: 'key:source-hash', label: 'Source', credentialID: 'stored-source' };
    await runtime.acquire(body({ sessionID: 'child', parentID: 'parent' }));
    runtime.invalidateAccount('intranet');

    runtime.noteFailoverMove({
      sessionID: 'child',
      kind: 'account',
      providerID: 'intranet',
      credentialID: 'stored-target',
      resetAt: 1_060_000,
    });
    let accounts = (await runtime.status()).accounts;
    expect(accounts.find((entry) => entry.key === 'key:source-hash').owner).toBeNull();

    await runtime.release({ sessionID: 'parent', providerID: 'intranet' });
    accounts = (await runtime.status()).accounts;
    expect(accounts.find((entry) => entry.key === 'key:target-hash').owner).toMatchObject({ sessionId: 'child' });
  });

  it('merges two states of one lineage, keeps both active members and carries the cooldown lease', async () => {
    let account = { key: 'credential:a', label: 'A', credentialID: 'a' };
    const { runtime } = await setup(
      { requests: 10, windowMinutes: 10, gateways: ['http://gw.corp'] },
      { resolveAccount: async () => account },
    );
    await runtime.acquire(body({ sessionID: 's1' }));
    account = { key: 'credential:b', label: 'B', credentialID: 'b' };
    await runtime.acquire(body({ sessionID: 's2', parentID: 's1' }));
    await runtime.report({
      providerID: 'intranet',
      sessionID: 's2',
      accountKey: 'credential:b',
      url: 'http://gw.corp/v1/chat',
      status: 429,
      retryAfterMs: 120_000,
    });

    account = { key: 'credential:a', label: 'A', credentialID: 'a', aliases: ['credential:b'] };
    await runtime.acquire(body({ sessionID: 's3' }));
    let state = (await runtime.status()).accounts[0];
    expect(state).toMatchObject({
      key: 'credential:a',
      limitedUntil: 1_120_000,
      owner: { sessionId: 's2' },
    });
    expect(state.owner.leaseUntil).toBeGreaterThanOrEqual(1_120_000 + OWNER_LEASE_TTL_MS);

    await runtime.release({ sessionID: 's2' });
    state = (await runtime.status()).accounts[0];
    expect(state.owner).toMatchObject({ sessionId: 's1' });
  });

  it('keeps only the survivor lineage active members when merging different lineages', async () => {
    let account = { key: 'credential:a', label: 'A', credentialID: 'a' };
    const { runtime, advance } = await setup(
      { requests: 10, windowMinutes: 10, gateways: ['http://gw.corp'] },
      { resolveAccount: async () => account },
    );
    await runtime.acquire(body({ sessionID: 's1' }));
    account = { key: 'credential:b', label: 'B', credentialID: 'b' };
    await runtime.acquire(body({ sessionID: 's9' }));
    advance(10_000);
    await runtime.heartbeat({ sessionID: 's9', providerID: 'intranet' });

    account = { key: 'credential:a', label: 'A', credentialID: 'a', aliases: ['credential:b'] };
    await runtime.acquire(body({ sessionID: 's9' }));
    expect((await runtime.status()).accounts[0]).toMatchObject({ key: 'credential:a', owner: { sessionId: 's9' } });

    await runtime.release({ sessionID: 's9' });
    expect((await runtime.status()).accounts[0].owner).toBeNull();
  });

  it('releases an owner lease created by a request key when the plugin releases that key', async () => {
    const { runtime } = await setup({ requests: 2, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 's1', requestKey: 'k1' }));
    await runtime.release({ sessionID: 's1', requestKey: 'k1', providerID: 'intranet' });
    expect((await runtime.status()).accounts[0].owner).toBeNull();

    await runtime.acquire(body({ sessionID: 's1', requestKey: 'k2' }));
    await runtime.release({ sessionID: 's1', requestKey: 'other', providerID: 'intranet' });
    expect((await runtime.status()).accounts[0].owner).toMatchObject({ sessionId: 's1' });
    await runtime.release({ sessionID: 's1', providerID: 'intranet' });
    expect((await runtime.status()).accounts[0].owner).toBeNull();
  });

  it('keeps an active owner lineage across more than 2048 remembered sessions', async () => {
    const { runtime } = await setup({ requests: 10, windowMinutes: 10, gateways: ['http://gw.corp'] });
    await runtime.acquire(body({ sessionID: 'parent' }));
    await runtime.acquire(body({ sessionID: 'child', parentID: 'parent' }));

    for (let index = 0; index < 2_100; index += 1) {
      await runtime.heartbeat({ sessionID: `noise-${index}`, parentID: `noise-parent-${index}` });
    }

    const answer = await runtime.acquire(body({ sessionID: 'child' }));
    expect(answer).toMatchObject({ action: 'pass', owner: true });
  });
});
