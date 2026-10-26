import {
  STATE_EVENT_POWER_LEVELS,
  type StateEvent,
  type WidgetApi,
} from '@matrix-widget-toolkit/api';
import { mockWidgetApi, type MockedWidgetApi } from '@matrix-widget-toolkit/testing';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vite-plus/test';

import {
  PLANNING_POKER_ROUND_EVENT,
  type PlanningPokerRoundEvent,
} from '../events/planning-poker-round-event';
import { createPlanningPokerStore, type PlanningPokerStore } from './planning-poker-store';

type SendResult = Awaited<ReturnType<WidgetApi['sendStateEvent']>>;

const deferredResponse = () => {
  let resolve: (value: SendResult) => void = () => {};
  const promise = new Promise<SendResult>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
};

const roundEvent = (
  id: string,
  content: PlanningPokerRoundEvent,
  timestamp = 1,
): StateEvent<PlanningPokerRoundEvent> => ({
  type: PLANNING_POKER_ROUND_EVENT,
  event_id: id,
  room_id: '!room:example.org',
  sender: '@alice:example.org',
  state_key: '',
  origin_server_ts: timestamp,
  content,
});

let widgetApi: MockedWidgetApi;
let store: PlanningPokerStore;
let disconnect: () => void;
let sendStateEvent: MockInstance<WidgetApi['sendStateEvent']>;

beforeEach(() => {
  widgetApi = mockWidgetApi({ userId: '@alice:example.org', roomId: '!room:example.org' });
  sendStateEvent = vi.spyOn(widgetApi, 'sendStateEvent');
  store = createPlanningPokerStore(widgetApi);
  disconnect = store.getState().connect();
  widgetApi.mockSendStateEvent({
    ...roundEvent('$power', { active: false }),
    type: STATE_EVENT_POWER_LEVELS,
    content: { users: { '@alice:example.org': 50 } },
  });
});

afterEach(() => {
  disconnect();
  widgetApi.stop();
  vi.restoreAllMocks();
});

it('locks immediately, trims the optional label, and waits for the matching state event', async () => {
  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org', event_id: '$new' });
  const request = store.getState().startRound('  Story https://example.org/123  ');

  expect(store.getState().pendingRoundAction).toBe('start');
  expect(await store.getState().startRound('duplicate')).toBe(false);
  expect(sendStateEvent).toHaveBeenCalledExactlyOnceWith(PLANNING_POKER_ROUND_EVENT, {
    active: true,
    label: 'Story https://example.org/123',
  });

  widgetApi.mockSendStateEvent(
    roundEvent('$unrelated', { active: true, label: 'Story https://example.org/123' }),
  );
  expect(store.getState().pendingRoundAction).toBe('start');
  widgetApi.mockSendStateEvent(
    roundEvent('$new', { active: true, label: 'Story https://example.org/123' }, 2),
  );

  expect(await request).toBe(true);
  expect(store.getState().pendingRoundAction).toBeUndefined();
});

it('also waits for the send response when the state event arrives first', async () => {
  const response = deferredResponse();
  sendStateEvent.mockReturnValue(response.promise);
  const request = store.getState().startRound();
  await vi.waitFor(() => expect(sendStateEvent).toHaveBeenCalledOnce());
  widgetApi.mockSendStateEvent(roundEvent('$new', { active: true }));

  expect(store.getState().pendingRoundAction).toBe('start');
  expect(await store.getState().revealRound()).toBe(false);
  response.resolve({ room_id: '!room:example.org', event_id: '$new' });

  expect(await request).toBe(true);
  expect(store.getState().pendingRoundAction).toBeUndefined();
  expect(sendStateEvent).toHaveBeenCalledTimes(1);
});

it('preserves the label while revealing and blocks a new round until the reveal is observed', async () => {
  const content = { active: true, label: 'Ticket 123', extension: 'preserve' };
  widgetApi.mockSendStateEvent(roundEvent('$round', content));
  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org', event_id: '$closed' });
  const request = store.getState().revealRound();
  expect(await store.getState().revealRound()).toBe(false);

  expect(sendStateEvent).toHaveBeenCalledExactlyOnceWith(PLANNING_POKER_ROUND_EVENT, {
    ...content,
    active: false,
  });
  widgetApi.mockSendStateEvent(roundEvent('$another-closed', { ...content, active: false }, 2));
  expect(await store.getState().startRound()).toBe(false);
  expect(store.getState().pendingRoundAction).toBe('reveal');
  const closedRound = {
    ...roundEvent('$closed', { ...content, active: false }, 3),
    unsigned: { replaces_state: '$round' },
  };
  widgetApi.mockSendStateEvent(closedRound);

  expect(await request).toBe(true);
  expect(store.getState().round?.content.label).toBe('Ticket 123');
  expect(store.getState().pendingRoundAction).toBeUndefined();
});

it('omits a blank label and refuses inapplicable actions', async () => {
  expect(await store.getState().revealRound()).toBe(false);
  expect(await store.getState().startRound('   ')).toBe(true);
  expect(sendStateEvent).toHaveBeenCalledExactlyOnceWith(PLANNING_POKER_ROUND_EVENT, {
    active: true,
  });
  expect(store.getState().round?.content).toEqual({ active: true });
  expect(store.getState().pendingRoundAction).toBeUndefined();
  expect(await store.getState().startRound('not allowed')).toBe(false);
  expect(sendStateEvent).toHaveBeenCalledTimes(1);
});

it('unlocks after a failed request and allows an explicit retry', async () => {
  sendStateEvent.mockRejectedValueOnce(new Error('Homeserver unavailable'));
  await expect(store.getState().startRound('Retry me')).rejects.toThrow('Homeserver unavailable');
  expect(store.getState().pendingRoundAction).toBeUndefined();
  expect(store.getState().round).toBeUndefined();

  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org', event_id: '$retry' });
  const retry = store.getState().startRound('Retry me');
  widgetApi.mockSendStateEvent(roundEvent('$retry', { active: true, label: 'Retry me' }));
  expect(await retry).toBe(true);
});

it('keeps the active round and its cards when revealing fails', async () => {
  const round = roundEvent('$round', { active: true, label: 'Keep this topic' });
  widgetApi.mockSendStateEvent(round);
  const previousRound = store.getState().round;
  sendStateEvent.mockRejectedValue(new Error('Send failed'));

  await expect(store.getState().revealRound()).rejects.toThrow('Send failed');

  expect(store.getState().round).toBe(previousRound);
  expect(store.getState().pendingRoundAction).toBeUndefined();
});

it('accepts its confirmation without rolling back a newer round from another client', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  widgetApi.mockSendStateEvent(roundEvent('$round', { active: true }));
  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org', event_id: '$closed' });
  const request = store.getState().revealRound();
  await vi.waitFor(() => expect(sendStateEvent).toHaveBeenCalledOnce());
  widgetApi.mockSendStateEvent(
    roundEvent('$newer', { active: true, label: 'Another client started this' }, 3),
  );
  widgetApi.mockSendStateEvent(roundEvent('$closed', { active: false }, 2));

  expect(await request).toBe(true);
  expect(store.getState().pendingRoundAction).toBeUndefined();
  expect(store.getState().round?.event_id).toBe('$newer');
});

it('supports clients which acknowledge without returning an event ID', async () => {
  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org' });
  const request = store.getState().startRound('Expected topic');
  await vi.waitFor(() => expect(sendStateEvent).toHaveBeenCalledOnce());
  widgetApi.mockSendStateEvent(roundEvent('$other', { active: true, label: 'Different topic' }));
  expect(store.getState().pendingRoundAction).toBe('start');
  widgetApi.mockSendStateEvent(
    roundEvent('$matching', { active: true, label: 'Expected topic' }, 2),
  );

  expect(await request).toBe(true);
  expect(store.getState().pendingRoundAction).toBeUndefined();
});

it('blocks starting and revealing if permission is revoked while the controls are open', async () => {
  widgetApi.mockSendStateEvent({
    ...roundEvent('$power-revoked', { active: false }),
    type: STATE_EVENT_POWER_LEVELS,
    content: { users: { '@alice:example.org': 0 } },
  });
  expect(await store.getState().startRound('Not allowed')).toBe(false);
  widgetApi.mockSendStateEvent(roundEvent('$active', { active: true }));
  expect(await store.getState().revealRound()).toBe(false);
  expect(await store.getState().updateRoundLabel('Not allowed', '$active')).toBe(false);
  expect(sendStateEvent).not.toHaveBeenCalled();
  expect(store.getState().pendingRoundAction).toBeUndefined();
});

it('edits an active label while preserving round identity and extension fields', async () => {
  widgetApi.mockSendStateEvent(
    roundEvent('$round', { active: true, label: 'Old topic', extension: 'keep' }),
  );
  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org', event_id: '$edited' });
  const request = store.getState().updateRoundLabel('  New topic  ', '$round');
  expect(store.getState().pendingRoundAction).toBe('edit');
  expect(await store.getState().updateRoundLabel('Duplicate', '$round')).toBe(false);
  await vi.waitFor(() =>
    expect(sendStateEvent).toHaveBeenCalledExactlyOnceWith(PLANNING_POKER_ROUND_EVENT, {
      active: true,
      label: 'New topic',
      extension: 'keep',
      round_id: '$round',
    }),
  );
  widgetApi.mockSendStateEvent(
    roundEvent(
      '$edited',
      { active: true, label: 'New topic', extension: 'keep', round_id: '$round' },
      2,
    ),
  );
  expect(await request).toBe(true);
  expect(store.getState().pendingRoundAction).toBeUndefined();

  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org', event_id: '$closed' });
  const reveal = store.getState().revealRound();
  await vi.waitFor(() =>
    expect(sendStateEvent).toHaveBeenLastCalledWith(PLANNING_POKER_ROUND_EVENT, {
      active: false,
      label: 'New topic',
      extension: 'keep',
      round_id: '$round',
    }),
  );
  widgetApi.mockSendStateEvent(
    roundEvent(
      '$closed',
      { active: false, label: 'New topic', extension: 'keep', round_id: '$round' },
      3,
    ),
  );
  expect(await reveal).toBe(true);
});

it('allows clearing a revealed round label without restarting the round', async () => {
  const closedRound = {
    ...roundEvent('$closed', { active: false, label: 'Old topic' }),
    unsigned: { replaces_state: '$round' },
  };
  widgetApi.mockSendStateEvent(closedRound);
  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org', event_id: '$edited' });
  const request = store.getState().updateRoundLabel('   ', '$closed');
  await vi.waitFor(() =>
    expect(sendStateEvent).toHaveBeenCalledExactlyOnceWith(PLANNING_POKER_ROUND_EVENT, {
      active: false,
      label: undefined,
      round_id: '$round',
    }),
  );
  widgetApi.mockSendStateEvent(roundEvent('$edited', { active: false, round_id: '$round' }, 2));
  expect(await request).toBe(true);
  expect(store.getState().round?.content.active).toBe(false);
});

it('refuses edits if no round exists or the editor refers to an older state', async () => {
  expect(await store.getState().updateRoundLabel('Topic', '$missing')).toBe(false);
  widgetApi.mockSendStateEvent(roundEvent('$new-round', { active: true }));
  expect(await store.getState().updateRoundLabel('Old draft', '$old-round')).toBe(false);
  expect(sendStateEvent).not.toHaveBeenCalled();
});

it('preserves the original label after a failed edit and allows retrying', async () => {
  const round = roundEvent('$round', { active: true, label: 'Old topic' });
  widgetApi.mockSendStateEvent(round);
  const previousRound = store.getState().round;
  sendStateEvent.mockRejectedValueOnce(new Error('Send failed'));
  await expect(store.getState().updateRoundLabel('New topic', '$round')).rejects.toThrow(
    'Send failed',
  );
  expect(store.getState().pendingRoundAction).toBeUndefined();
  expect(store.getState().round).toBe(previousRound);
  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org', event_id: '$retry' });
  const retry = store.getState().updateRoundLabel('New topic', '$round');
  widgetApi.mockSendStateEvent(
    roundEvent('$retry', { active: true, label: 'New topic', round_id: '$round' }, 2),
  );
  expect(await retry).toBe(true);
});

it('requires the original round reference when confirming an edit without a response event ID', async () => {
  widgetApi.mockSendStateEvent(roundEvent('$round', { active: true }));
  sendStateEvent.mockResolvedValue({ room_id: '!room:example.org' });
  const request = store.getState().updateRoundLabel('Topic', '$round');
  await vi.waitFor(() => expect(sendStateEvent).toHaveBeenCalledOnce());
  widgetApi.mockSendStateEvent(roundEvent('$unrelated', { active: true, label: 'Topic' }, 2));
  expect(store.getState().pendingRoundAction).toBe('edit');
  widgetApi.mockSendStateEvent(
    roundEvent('$edited', { active: true, label: 'Topic', round_id: '$round' }, 3),
  );
  expect(await request).toBe(true);
});
