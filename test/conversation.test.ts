import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sleep } from '../src/errors.js';
import { fixture } from './fixture.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'call-grokbot-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
describe('conversation lifecycle', () => {
  it('asks an existing bot, waits for a real settlement and advances unread state', async () => {
    const f = fixture(dir);
    const result = await f.conversations.ask({
      message: 'task',
      wait_seconds: 2,
    });
    expect(result).toMatchObject({
      agent: 'free',
      status: 'finished',
      reply: 'fixture-reply',
      messageSent: true,
    });
    const next = await f.conversations.check({ wait_seconds: 1 });
    expect(next.status).toBe('finished');
    expect(next.reply).toBeUndefined();
    expect(f.backend.sends).toHaveLength(1);
  });
  it('does not mistake a quick acknowledgement for completion', async () => {
    const f = fixture(dir);
    f.backend.replyOnly = true;
    const result = await f.conversations.ask({
      message: 'task',
      wait_seconds: 1,
    });
    expect(result.status).toBe('running');
    expect(result.reply).toBe('fixture-reply');
  });
  it('does not report completion after busy becomes idle without a new settlement', async () => {
    const f = fixture(dir);
    f.backend.noSettlement = true;
    const result = await f.conversations.ask({
      message: 'task',
      wait_seconds: 1,
    });
    expect(result.status).toBe('running');
    expect(result.reply).toBe('fixture-reply');
  });
  it('warns before browser expiry while returning the completed result', async () => {
    const f = fixture(dir);
    const identity = await f.auth.identity();
    vi.spyOn(f.auth, 'identity').mockResolvedValue({
      ...identity,
      expiresAt: Date.now() + 240000,
    });
    const result = await f.conversations.ask({
      message: 'task',
      wait_seconds: 1,
    });
    expect(result.status).toBe('finished');
    expect(result.note).toContain('auth refresh');
    expect(result.note).not.toContain('do not resend');
  });
  it('refuses to send if the state snapshot does not identify the requested bot', async () => {
    const f = fixture(dir);
    f.backend.missingState = true;
    await expect(
      f.conversations.ask({ message: 'task', wait_seconds: 0 }),
    ).rejects.toMatchObject({ code: 'BOT_STATE_UNAVAILABLE' });
    expect(f.backend.sends).toHaveLength(0);
  });
  describe('sparse live snapshots', () => {
    const agentId = 'fixture-bot';
    const idle = { agentId, client: { agentId }, isRunning: false };
    function sparse() {
      const f = fixture(dir);
      f.backend.clientOnly = true;
      const status = vi.spyOn(f.backend, 'agentStatus').mockResolvedValue(idle);
      return { ...f, status };
    }
    it('confirms the default session before sending and waits for settlement', async () => {
      const f = sparse();
      const result = await f.conversations.ask({
        message: 'task',
        wait_seconds: 1,
      });
      expect(f.status).toHaveBeenCalledOnce();
      expect(f.status.mock.calls[0]?.[0]).toBe(agentId);
      expect(result).toMatchObject({
        status: 'finished',
        reply: 'fixture-reply',
      });
      expect(f.backend.sends).toHaveLength(1);
    });
    it('does not infer the state of a named session from an agent-level record', async () => {
      const f = sparse();
      vi.spyOn(f.conversations.backend, 'sessions').mockResolvedValue({
        sessions: [{ sessionId: 'named-main', kind: 1 }],
      });
      await expect(
        f.conversations.ask({ message: 'task', wait_seconds: 0 }),
      ).rejects.toMatchObject({ code: 'BOT_STATE_UNAVAILABLE' });
      expect(f.status).not.toHaveBeenCalled();
      expect(f.backend.sends).toHaveLength(0);
    });
    it('keeps a pending turn open without settlement, even when the status is idle', async () => {
      const f = sparse();
      f.backend.neverFinish = true;
      await f.conversations.ask({ message: 'task', wait_seconds: 0 });
      expect((await f.conversations.check({ wait_seconds: 0 })).status).toBe(
        'running',
      );
      await expect(
        f.conversations.ask({ message: 'again', wait_seconds: 0 }),
      ).rejects.toMatchObject({ code: 'BOT_PENDING' });
      expect(f.backend.sends).toHaveLength(1);
    });
    it.each([
      ['absent', undefined, 'BOT_STATE_UNAVAILABLE'],
      ['foreign bot', { ...idle, agentId: 'foreign' }, 'BOT_STATE_UNAVAILABLE'],
      [
        'foreign client',
        { ...idle, client: { agentId: 'foreign' } },
        'BOT_STATE_UNAVAILABLE',
      ],
      ['busy', { ...idle, isRunning: true }, 'BOT_BUSY'],
      [
        'other session',
        {
          ...idle,
          live: {
            agentId,
            sessionId: 'other',
            isRunning: false,
            isComposingMessage: false,
            isRetrying: false,
            hasRunningSubagents: false,
          },
        },
        'BOT_STATE_UNAVAILABLE',
      ],
      [
        'composing',
        {
          ...idle,
          live: {
            agentId,
            sessionId: '',
            isRunning: false,
            isComposingMessage: true,
            isRetrying: false,
            hasRunningSubagents: false,
          },
        },
        'BOT_BUSY',
      ],
    ] as const)(
      'refuses to send on %s status',
      async (_label, status, code) => {
        const f = sparse();
        f.status.mockResolvedValue(status);
        await expect(
          f.conversations.ask({ message: 'task', wait_seconds: 0 }),
        ).rejects.toMatchObject({ code });
        expect(f.backend.sends).toHaveLength(0);
      },
    );
  });
  it('wait_seconds=0 returns and check resumes without another send', async () => {
    const f = fixture(dir);
    f.backend.delay = 80;
    const result = await f.conversations.ask({
      message: 'task',
      wait_seconds: 0,
    });
    expect(result.status).toBe('running');
    await sleep(100);
    const next = await f.conversations.check({ wait_seconds: 1 });
    expect(next).toMatchObject({ status: 'finished', reply: 'fixture-reply' });
    expect(f.backend.sends).toHaveLength(1);
  });
  it('never creates or sends to missing or ambiguous names', async () => {
    const f = fixture(dir, { CALL_GROKBOT_AGENTS: 'typo' });
    await expect(
      f.conversations.ask({ message: 'task', wait_seconds: 0 }),
    ).rejects.toMatchObject({ code: 'BOT_NOT_UNIQUE' });
    expect(f.backend.sends).toHaveLength(0);
  });
  it('does not read old history on the first contact', async () => {
    const f = fixture(dir);
    f.backend.entries.push({
      seq: '10',
      updatedSeq: '10',
      entryKind: 'send-message',
      body: Buffer.from('old private reply').toString('base64'),
    });
    // The fixture's new sequence must be greater than its existing history.
    f.backend.neverFinish = true;
    const result = await f.conversations.ask({
      message: 'task',
      wait_seconds: 0,
    });
    expect(result.reply).toBeUndefined();
  });
  it('does not leak frames belonging to a different bot', async () => {
    const f = fixture(dir);
    f.backend.foreignFrames = true;
    const result = await f.conversations.ask({
      message: 'task',
      wait_seconds: 2,
    });
    expect(result.reply).toBe('fixture-reply');
    expect(JSON.stringify(result)).not.toContain('must not leak');
  });
  it('separates prior unread replies from the answer to the new task', async () => {
    const f = fixture(dir);
    await f.conversations.ask({ message: 'first', wait_seconds: 1 });
    f.backend.entries.push({
      seq: '2',
      updatedSeq: '2',
      entryKind: 'send-message',
      body: Buffer.from('prior unread reply').toString('base64'),
    });
    const result = await f.conversations.ask({
      message: 'second',
      wait_seconds: 1,
    });
    expect(result.earlierReplies).toEqual(['prior unread reply']);
    expect(result.reply).toBe('fixture-reply');
  });
  it('keeps a historical card separate from a new answer and advances once', async () => {
    const f = fixture(dir);
    await f.conversations.ask({ message: 'first', wait_seconds: 1 });
    f.backend.entries.push({
      seq: '2',
      entryKind: 'send-message',
      body: Buffer.from(
        JSON.stringify({
          message: { type: 'widget', widget: { text: 'private' } },
        }),
      ).toString('base64'),
    });
    const r = await f.conversations.ask({ message: 'next', wait_seconds: 1 });
    expect(r.earlierReplies).toEqual(['[Grok Bot: widget. View in the app.]']);
    expect(r.reply).toBe('fixture-reply');
    expect(r.status).toBe('finished');
    expect(
      (await f.conversations.check({ wait_seconds: 0 })).reply,
    ).toBeUndefined();
    expect(f.backend.sends).toHaveLength(2);
  });
  it('keeps late history out of the answer across a zero-wait ask and check', async () => {
    const f = fixture(dir);
    await f.conversations.ask({ message: 'first', wait_seconds: 1 });
    f.backend.entries.push({
      seq: '2',
      entryKind: 'send-message',
      body: Buffer.from('old').toString('base64'),
    });
    f.backend.replayDelay = 350;
    const sent = await f.conversations.ask({
      message: 'next',
      wait_seconds: 0,
    });
    expect(sent.status).toBe('running');
    await sleep(60);
    const early = await f.conversations.check({ wait_seconds: 0 });
    expect(early.status).toBe('running');
    const r = await f.conversations.check({ wait_seconds: 2 });
    expect(r.earlierReplies).toEqual(['old']);
    expect(r.reply).toBe('fixture-reply');
    expect(r.status).toBe('finished');
    expect(r.messageSent).toBeUndefined();
    expect(f.backend.sends).toHaveLength(2);
    expect(
      (await f.conversations.check({ wait_seconds: 0 })).reply,
    ).toBeUndefined();
  });
  it('waits for unread rows on an idle contact even after an earlier settlement', async () => {
    const f = fixture(dir);
    await f.conversations.ask({ message: 'first', wait_seconds: 1 });
    f.backend.entries.push({
      seq: '2',
      entryKind: 'send-message',
      body: Buffer.from('late').toString('base64'),
    });
    f.backend.replayDelay = 300;
    expect((await f.conversations.check({ wait_seconds: 0 })).status).toBe(
      'running',
    );
    expect(await f.conversations.check({ wait_seconds: 2 })).toMatchObject({
      status: 'finished',
      reply: 'late',
    });
  });
  it('does not finish an ordinary turn on a settlement before the reply is visible', async () => {
    const f = fixture(dir);
    f.backend.neverFinish = true;
    await f.conversations.ask({ message: 'first', wait_seconds: 0 });
    f.backend.busy = false;
    f.backend.settlement = 'after';
    expect((await f.conversations.check({ wait_seconds: 1 })).status).toBe(
      'running',
    );
    f.backend.entries.push({
      seq: '1',
      entryKind: 'send-message',
      body: Buffer.from('late').toString('base64'),
    });
    expect(await f.conversations.check({ wait_seconds: 1 })).toMatchObject({
      status: 'finished',
      reply: 'late',
    });
  });
  it('filters local contact metadata through the configured allowlist', async () => {
    const f = fixture(dir);
    await f.conversations.ask({ message: 'first', wait_seconds: 1 });
    const first = Object.entries((await f.contacts.read()).accounts)[0];
    if (!first?.[1][0]) throw new Error('Missing fixture contact');
    const [account, contacts] = first;
    await f.contacts.save(account, {
      ...contacts[0],
      name: 'private-other',
      agentId: 'other',
    });
    expect((await f.conversations.list()).contacted.map((c) => c.name)).toEqual(
      ['free'],
    );
  });
  it('prefers the exact contact name and rejects an ambiguous case-only match', async () => {
    const f = fixture(dir);
    f.config.agents = undefined;
    await f.conversations.ask({
      agent: 'free',
      message: 'first',
      wait_seconds: 1,
    });
    const first = Object.entries((await f.contacts.read()).accounts)[0];
    if (!first?.[1][0]) throw new Error('Missing fixture contact');
    const [account, contacts] = first;
    await f.contacts.save(account, {
      ...contacts[0],
      name: 'Free',
      agentId: 'other',
    });
    const interrupt = vi.spyOn(f.backend, 'interrupt');
    await f.conversations.interrupt('free');
    expect(interrupt.mock.calls[0]?.[0]).toBe('fixture-bot');
    await expect(f.conversations.interrupt('FREE')).rejects.toMatchObject({
      code: 'CONTACT_AMBIGUOUS',
    });
  });
  it('rejects an app-busy bot before sending', async () => {
    const f = fixture(dir);
    f.backend.busy = true;
    await expect(
      f.conversations.ask({ message: 'task', wait_seconds: 0 }),
    ).rejects.toMatchObject({ code: 'BOT_BUSY' });
    expect(f.backend.sends).toHaveLength(0);
  });
  it('blocks duplicate asks while an earlier message is pending', async () => {
    const f = fixture(dir);
    f.backend.neverFinish = true;
    await f.conversations.ask({ message: 'first', wait_seconds: 0 });
    await expect(
      f.conversations.ask({ message: 'second', wait_seconds: 0 }),
    ).rejects.toMatchObject({ code: 'BOT_PENDING' });
    expect(f.backend.sends).toHaveLength(1);
  });
  it('preserves the message id and unread cursor after an ambiguous send', async () => {
    const f = fixture(dir);
    f.backend.failSend = true;
    await expect(
      f.conversations.ask({ message: 'task', wait_seconds: 0 }),
    ).rejects.toThrow();
    const state = await f.contacts.read();
    const contact = Object.values(state.accounts)[0]?.[0];
    expect(contact).toMatchObject({
      uncertain: true,
      pending: true,
      cursor: '0',
    });
    expect(contact?.messageId).toBe(f.backend.sends[0]);
    await f.conversations.check({ wait_seconds: 0 });
    expect(f.backend.sends).toHaveLength(1);
  });
  it('preserves unread replies if a client cancels after send', async () => {
    const f = fixture(dir);
    f.backend.delay = 80;
    const controller = new AbortController();
    const pending = f.conversations.ask(
      { message: 'task', wait_seconds: 2 },
      { signal: controller.signal },
    );
    while (!f.backend.sends.length) await sleep(2);
    controller.abort();
    await expect(pending).rejects.toThrow();
    await sleep(110);
    const result = await f.conversations.check({ wait_seconds: 1 });
    expect(result.reply).toBe('fixture-reply');
    expect(f.backend.sends).toHaveLength(1);
  });
  it('restores unread positions when cancellation arrives during the state commit', async () => {
    const f = fixture(dir);
    const controller = new AbortController();
    const save = f.contacts.save.bind(f.contacts);
    vi.spyOn(f.contacts, 'save').mockImplementation(
      async (account, contact) => {
        await save(account, contact);
        if (contact.cursor !== '0') controller.abort();
      },
    );
    await expect(
      f.conversations.ask(
        { message: 'task', wait_seconds: 1 },
        { signal: controller.signal },
      ),
    ).rejects.toThrow();
    expect(
      Object.values((await f.contacts.read()).accounts)[0]?.[0]?.cursor,
    ).toBe('0');
    expect((await f.conversations.check({ wait_seconds: 1 })).reply).toBe(
      'fixture-reply',
    );
  });
  it('keeps the pending guard when send status is unknown', async () => {
    const f = fixture(dir);
    f.backend.failSend = true;
    await expect(
      f.conversations.ask({ message: 'task', wait_seconds: 0 }),
    ).rejects.toThrow();
    vi.spyOn(f.backend, 'sendStatus').mockResolvedValue({
      status: 'GROK_BOT_SEND_STATUS_UNSPECIFIED',
    });
    await expect(
      f.conversations.check({ wait_seconds: 0 }),
    ).rejects.toMatchObject({ code: 'SEND_UNCONFIRMED' });
    expect(f.backend.sends).toHaveLength(1);
    expect(
      Object.values((await f.contacts.read()).accounts)[0]?.[0]?.pending,
    ).toBe(true);
  });
  it('interrupt runs while ask is waiting, without waiting for the agent lock', async () => {
    const f = fixture(dir);
    f.backend.neverFinish = true;
    const pending = f.conversations.ask({ message: 'task', wait_seconds: 2 });
    while (!f.backend.sends.length) await sleep(2);
    expect((await f.conversations.interrupt(undefined)).interrupted).toBe(true);
    expect((await pending).status).toBe('finished');
    expect(f.backend.interrupts).toBe(1);
  });
  it('check and interrupt cannot accidentally contact a new bot', async () => {
    const f = fixture(dir);
    await expect(
      f.conversations.check({ wait_seconds: 0 }),
    ).rejects.toMatchObject({ code: 'CONTACT_REQUIRED' });
    await expect(f.conversations.interrupt(undefined)).rejects.toMatchObject({
      code: 'CONTACT_REQUIRED',
    });
    expect(f.backend.botCalls).toBe(0);
  });
  it('returns a failed bot turn without consuming its cursor', async () => {
    const f = fixture(dir);
    f.backend.failTurn = true;
    await expect(
      f.conversations.ask({ message: 'task', wait_seconds: 1 }),
    ).rejects.toMatchObject({ code: 'BOT_TURN_FAILED' });
    expect(
      Object.values((await f.contacts.read()).accounts)[0]?.[0]?.cursor,
    ).toBe('0');
  });
  it('observes logout during a wait before returning data', async () => {
    const f = fixture(dir);
    const pending = f.conversations.ask({ message: 'task', wait_seconds: 1 });
    while (!f.backend.sends.length) await sleep(2);
    f.logout();
    await expect(pending).rejects.toThrow('signed out');
    expect(
      Object.values((await f.contacts.read()).accounts)[0]?.[0]?.cursor,
    ).toBe('0');
  });
});
