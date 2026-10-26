import {
  STATE_EVENT_CREATE,
  STATE_EVENT_POWER_LEVELS,
  STATE_EVENT_ROOM_MEMBER,
  type RoomEvent,
  type StateEvent,
} from '@matrix-widget-toolkit/api';
import { mockWidgetApi, type MockedWidgetApi } from '@matrix-widget-toolkit/testing';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';

import {
  PLANNING_POKER_CARD_EVENT,
  type PlanningPokerCardEvent,
} from '../events/planning-poker-card';
import {
  PLANNING_POKER_ROUND_EVENT,
  type PlanningPokerRoundEvent,
} from '../events/planning-poker-round-event';
import { createPlanningPokerStore, type PlanningPokerStore } from './planning-poker-store';

const roundEvent = (
  eventId: string,
  active: boolean,
  timestamp: number,
): StateEvent<PlanningPokerRoundEvent> => ({
  type: PLANNING_POKER_ROUND_EVENT,
  event_id: eventId,
  room_id: '!room:example.org',
  state_key: '',
  sender: '@alice:example.org',
  origin_server_ts: timestamp,
  content: { active },
});

const cardEvent = (
  roundId: string,
  value: PlanningPokerCardEvent['value'],
): RoomEvent<PlanningPokerCardEvent> => ({
  type: PLANNING_POKER_CARD_EVENT,
  event_id: '$card',
  room_id: '!room:example.org',
  sender: '@alice:example.org',
  origin_server_ts: 2,
  content: {
    value,
    'm.relates_to': { rel_type: 'm.reference', event_id: roundId },
  },
});

const memberEvent = (userId: string, membership: string): StateEvent<unknown> => ({
  ...roundEvent('$member', true, 3),
  type: STATE_EVENT_ROOM_MEMBER,
  state_key: userId,
  content: { membership },
});

let widgetApi: MockedWidgetApi;
let store: PlanningPokerStore;
let disconnect: () => void;

beforeEach(() => {
  widgetApi = mockWidgetApi({ userId: '@alice:example.org', roomId: '!room:example.org' });
  store = createPlanningPokerStore(widgetApi);
  disconnect = store.getState().connect();
});

afterEach(() => {
  disconnect();
  widgetApi.stop();
  vi.restoreAllMocks();
});

it('keeps cards hidden until their round arrives and clears them for a new round', () => {
  widgetApi.mockSendRoomEvent(cardEvent('$round', '5'));
  expect(store.getState().cards).toEqual([]);

  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  expect(store.getState().cards).toEqual([
    { id: '$card', sender: '@alice:example.org', displayName: '@alice:example.org', value: '5' },
  ]);

  widgetApi.mockSendStateEvent(roundEvent('$next-round', true, 3));
  expect(store.getState().cards).toEqual([]);
});

it('ignores injected card values instead of replacing a valid vote', () => {
  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  const validCard = cardEvent('$round', '5');
  widgetApi.mockSendRoomEvent(validCard);
  const cards = store.getState().cards;

  widgetApi.mockSendRoomEvent({
    ...validCard,
    event_id: '$injected-card',
    origin_server_ts: 3,
    content: { ...validCard.content, value: '<img src=x onerror=alert(1)>' },
  });

  expect(store.getState().cards).toBe(cards);
  expect(cards[0]?.value).toBe('5');
});

it('shows the replaced round cards after the round is closed', () => {
  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  widgetApi.mockSendRoomEvent(cardEvent('$round', '8'));
  const closedRound = {
    ...roundEvent('$closed-round', false, 3),
    unsigned: { replaces_state: '$round' },
  };
  widgetApi.mockSendStateEvent(closedRound);

  expect(store.getState().cards).toEqual([
    { id: '$card', sender: '@alice:example.org', displayName: '@alice:example.org', value: '8' },
  ]);
});

it('keeps votes associated with the original round through edits, reveals, and history replay', () => {
  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  widgetApi.mockSendRoomEvent(cardEvent('$round', '8'));
  for (const [eventId, active, timestamp] of [
    ['$edited', true, 3],
    ['$edited-again', true, 4],
    ['$closed', false, 5],
    ['$closed-edited', false, 6],
  ] as const) {
    widgetApi.mockSendStateEvent({
      ...roundEvent(eventId, active, timestamp),
      content: { active, label: 'Updated topic', round_id: '$round' },
    });
    expect(store.getState().cards[0]?.value).toBe('8');
  }
  widgetApi.mockSendStateEvent(roundEvent('$new-round', true, 7));
  expect(store.getState().cards).toEqual([]);
});

it('resolves cached votes when an edited round is the first state received', () => {
  widgetApi.mockSendRoomEvent(cardEvent('$original', '13'));
  widgetApi.mockSendStateEvent({
    ...roundEvent('$edited', true, 3),
    content: { active: true, label: 'Updated topic', round_id: '$original' },
  });
  expect(store.getState().cards[0]?.value).toBe('13');
});

it.each([undefined, null, 42, 'invalid', {}, { replaces_state: 42 }])(
  'ignores malformed replacement metadata: %j',
  (unsigned) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
    widgetApi.mockSendRoomEvent(cardEvent('$round', '3'));
    const cards = store.getState().cards;

    const closedRound = { ...roundEvent('$closed-round', false, 3), unsigned };
    widgetApi.mockSendStateEvent(closedRound);

    expect(store.getState().cards).toBe(cards);
    expect(warn).toHaveBeenCalledWith('Unhandled planning poker round state');
  },
);

it('unsubscribes on cleanup and can restart during a React StrictMode effect replay', () => {
  disconnect();
  const stateEvents = new Subject<StateEvent<unknown>>();
  const roomEvents = new Subject<RoomEvent<unknown>>();
  widgetApi.observeStateEvents.mockReturnValue(stateEvents);
  widgetApi.observeRoomEvents.mockReturnValue(roomEvents);
  disconnect = store.getState().connect();
  disconnect();
  expect(stateEvents.observed).toBe(false);
  expect(roomEvents.observed).toBe(false);

  disconnect = store.getState().connect();
  stateEvents.next(roundEvent('$round', true, 1));
  roomEvents.next(cardEvent('$round', '13'));

  expect(store.getState().cards[0]?.value).toBe('13');
  expect(stateEvents.observed).toBe(true);
  expect(roomEvents.observed).toBe(true);
});

it('publishes the round and its cached cards in one consistent snapshot', () => {
  widgetApi.mockSendRoomEvent(cardEvent('$round', '5'));
  const snapshots: { roundId: string | undefined; values: string[] }[] = [];
  const unsubscribe = store.subscribe((state) => {
    snapshots.push({
      roundId: state.round?.event_id,
      values: state.cards.map((card) => card.value),
    });
  });

  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));

  expect(snapshots).toEqual([{ roundId: '$round', values: ['5'] }]);
  unsubscribe();
});

it('keeps independent room stores isolated', () => {
  const otherApi = mockWidgetApi({ userId: '@bob:example.org', roomId: '!other:example.org' });
  const otherStore = createPlanningPokerStore(otherApi);
  const disconnectOther = otherStore.getState().connect();

  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  widgetApi.mockSendRoomEvent(cardEvent('$round', '8'));
  otherApi.mockSendStateEvent({
    ...roundEvent('$other-round', true, 2),
    room_id: '!other:example.org',
  });

  expect(store.getState().round?.event_id).toBe('$round');
  expect(store.getState().cards[0]?.value).toBe('8');
  expect(otherStore.getState().round?.event_id).toBe('$other-round');
  expect(otherStore.getState().cards).toEqual([]);
  disconnectOther();
  otherApi.stop();
});

it('does not duplicate subscriptions and makes old cleanup safe after reconnecting', () => {
  disconnect();
  const stateEvents = new Subject<StateEvent<unknown>>();
  const roomEvents = new Subject<RoomEvent<unknown>>();
  widgetApi.observeStateEvents.mockReturnValue(stateEvents);
  widgetApi.observeRoomEvents.mockReturnValue(roomEvents);
  disconnect = store.getState().connect();
  const oldDisconnect = disconnect;
  expect(store.getState().connect()).toBe(oldDisconnect);
  expect(stateEvents.observers).toHaveLength(4);
  expect(roomEvents.observers).toHaveLength(1);

  oldDisconnect();
  disconnect = store.getState().connect();
  oldDisconnect();

  expect(stateEvents.observers).toHaveLength(4);
  expect(roomEvents.observers).toHaveLength(1);
  stateEvents.next(roundEvent('$round', true, 1));
  expect(store.getState().round?.event_id).toBe('$round');
});

it('cleans up a partial connection if the SDK throws and allows reconnecting', () => {
  disconnect();
  const stateEvents = new Subject<StateEvent<unknown>>();
  const roomEvents = new Subject<RoomEvent<unknown>>();
  widgetApi.observeStateEvents.mockReturnValue(stateEvents);
  widgetApi.observeRoomEvents
    .mockImplementationOnce(() => {
      throw new Error('Cannot subscribe');
    })
    .mockReturnValue(roomEvents);
  const otherStore = createPlanningPokerStore(widgetApi);
  const initialObservers = stateEvents.observers.length;

  expect(() => otherStore.getState().connect()).toThrow('Cannot subscribe');
  expect(stateEvents.observers).toHaveLength(initialObservers);
  const stop = otherStore.getState().connect();
  expect(stateEvents.observers).toHaveLength(initialObservers + 4);
  stop();
  expect(stateEvents.observers).toHaveLength(initialObservers);
});

it('updates member names without mutating a previously published card snapshot', () => {
  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  widgetApi.mockSendRoomEvent(cardEvent('$round', '5'));
  const previousCards = store.getState().cards;

  widgetApi.mockSendStateEvent({
    ...roundEvent('$member', true, 3),
    type: STATE_EVENT_ROOM_MEMBER,
    state_key: '@alice:example.org',
    content: { membership: 'join', displayname: 'Alice' },
  });

  expect(previousCards[0]?.displayName).toBe('@alice:example.org');
  expect(store.getState().cards[0]?.displayName).toBe('Alice');
  expect(store.getState().cards).not.toBe(previousCards);
});

it('counts joined members once and updates the total when they leave or rejoin', () => {
  expect(store.getState().joinedMemberCount).toBe(0);
  widgetApi.mockSendStateEvent(memberEvent('@alice:example.org', 'join'));
  widgetApi.mockSendStateEvent(memberEvent('@bob:example.org', 'join'));
  expect(store.getState().joinedMemberCount).toBe(2);
  widgetApi.mockSendStateEvent(memberEvent('@alice:example.org', 'join'));
  expect(store.getState().joinedMemberCount).toBe(2);
  widgetApi.mockSendStateEvent(memberEvent('@bob:example.org', 'leave'));
  expect(store.getState().joinedMemberCount).toBe(1);
  widgetApi.mockSendStateEvent(memberEvent('@bob:example.org', 'join'));
  expect(store.getState().joinedMemberCount).toBe(2);
});

it.each(['invite', 'knock', 'leave', 'ban'])(
  'does not count %s memberships as active room members',
  (membership) => {
    widgetApi.mockSendStateEvent(memberEvent('@alice:example.org', 'join'));
    widgetApi.mockSendStateEvent(memberEvent('@bob:example.org', membership));
    expect(store.getState().joinedMemberCount).toBe(1);
    widgetApi.mockSendStateEvent(memberEvent('@alice:example.org', membership));
    expect(store.getState().joinedMemberCount).toBe(0);
  },
);

it('counts a changed vote once and clears votes, but not membership, for a new round', () => {
  widgetApi.mockSendStateEvent(memberEvent('@alice:example.org', 'join'));
  widgetApi.mockSendStateEvent(memberEvent('@bob:example.org', 'join'));
  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  widgetApi.mockSendRoomEvent(cardEvent('$round', '5'));
  widgetApi.mockSendRoomEvent({
    ...cardEvent('$round', '8'),
    event_id: '$updated-card',
    origin_server_ts: 3,
  });
  expect(store.getState().cards).toHaveLength(1);
  expect(store.getState().cards[0]?.value).toBe('8');
  expect(store.getState().joinedMemberCount).toBe(2);
  widgetApi.mockSendStateEvent(roundEvent('$new-round', true, 4));
  expect(store.getState().cards).toHaveLength(0);
  expect(store.getState().joinedMemberCount).toBe(2);
});

const powerEvent = (content: unknown): StateEvent<unknown> => ({
  ...roundEvent('$power', false, 1),
  type: STATE_EVENT_POWER_LEVELS,
  content,
});

it('starts with disabled controls until permission state arrives and reacts to updates', () => {
  expect(store.getState().canModifyRounds).toBe(false);
  widgetApi.mockSendStateEvent(powerEvent({ users: { '@alice:example.org': 50 } }));
  expect(store.getState().canModifyRounds).toBe(true);
  widgetApi.mockSendStateEvent(powerEvent({ users: { '@alice:example.org': 49 } }));
  expect(store.getState().canModifyRounds).toBe(false);
  widgetApi.mockSendStateEvent(powerEvent({ users_default: 75, state_default: 75 }));
  expect(store.getState().canModifyRounds).toBe(true);
});

it.each([
  [{}, false],
  [{ users_default: 50 }, true],
  [{ users_default: 50, users: { '@alice:example.org': 0 } }, false],
  [{ state_default: 0 }, true],
  [{ events_default: 0 }, false],
  [{ users_default: 50, events: { [PLANNING_POKER_ROUND_EVENT]: 51 } }, false],
  [{ state_default: 100, events: { [PLANNING_POKER_ROUND_EVENT]: 0 } }, true],
])(
  'compares initial power levels using Matrix defaults and event overrides: %j',
  (content, allowed) => {
    const api = mockWidgetApi({ userId: '@alice:example.org', roomId: '!room:example.org' });
    api.mockSendStateEvent(powerEvent(content));
    const initialStore = createPlanningPokerStore(api);
    const stop = initialStore.getState().connect();
    expect(initialStore.getState().canModifyRounds).toBe(allowed);
    stop();
    api.stop();
  },
);

it.each(['@alice:example.org', '@bob:example.org'])(
  'recognizes room version 12 creators, including additional creators: %s',
  (creator) => {
    widgetApi.mockSendStateEvent(powerEvent({ state_default: 1000, events_default: 1000 }));
    expect(store.getState().canModifyRounds).toBe(false);
    expect(store.getState().canVote).toBe(false);
    widgetApi.mockSendStateEvent({
      ...roundEvent('$create', false, 1),
      type: STATE_EVENT_CREATE,
      sender: creator,
      content: { room_version: '12', additional_creators: ['@alice:example.org'] },
    });
    expect(store.getState().canModifyRounds).toBe(true);
    expect(store.getState().canVote).toBe(true);
  },
);

it('does not infer permission without the current user ID', () => {
  const api = mockWidgetApi({ roomId: '!room:example.org' });
  Object.defineProperty(api, 'widgetParameters', { value: {} });
  api.mockSendStateEvent(powerEvent({ state_default: 0 }));
  const anonymousStore = createPlanningPokerStore(api);
  const stop = anonymousStore.getState().connect();
  expect(anonymousStore.getState().canModifyRounds).toBe(false);
  expect(anonymousStore.getState().canVote).toBe(false);
  stop();
  api.stop();
});

it.each([
  [{}, true],
  [{ events_default: 1 }, false],
  [{ users_default: 10, events_default: 10 }, true],
  [{ users_default: 10, users: { '@alice:example.org': 0 }, events_default: 10 }, false],
  [{ state_default: 100 }, true],
  [{ events_default: 100, events: { [PLANNING_POKER_CARD_EVENT]: 0 } }, true],
  [{ users_default: 50, events_default: 0, events: { [PLANNING_POKER_CARD_EVENT]: 51 } }, false],
  [{ users_default: 50, events_default: 100, events: { [PLANNING_POKER_CARD_EVENT]: 50 } }, true],
])('checks voting power using room-event defaults and overrides: %j', (content, allowed) => {
  widgetApi.mockSendStateEvent(powerEvent(content));
  expect(store.getState().canVote).toBe(allowed);
});

it('tracks voting permissions independently of round-management permissions', () => {
  expect(store.getState().canVote).toBe(false);
  widgetApi.mockSendStateEvent(
    powerEvent({ state_default: 0, events: { [PLANNING_POKER_CARD_EVENT]: 50 } }),
  );
  expect(store.getState().canModifyRounds).toBe(true);
  expect(store.getState().canVote).toBe(false);

  widgetApi.mockSendStateEvent(powerEvent({ state_default: 50, events_default: 0 }));
  expect(store.getState().canModifyRounds).toBe(false);
  expect(store.getState().canVote).toBe(true);
});

it('sends votes and rechecks permission when it is revoked or restored', async () => {
  const sendRoomEvent = vi.spyOn(widgetApi, 'sendRoomEvent');
  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  const vote = store.getState().vote;
  expect(await vote('5', '$round')).toBe(false);
  expect(sendRoomEvent).not.toHaveBeenCalled();

  widgetApi.mockSendStateEvent(powerEvent({}));
  expect(await vote('5', '$round')).toBe(true);
  expect(sendRoomEvent).toHaveBeenCalledExactlyOnceWith(PLANNING_POKER_CARD_EVENT, {
    value: '5',
    'm.relates_to': { rel_type: 'm.reference', event_id: '$round' },
  });
  expect(store.getState().cards[0]?.value).toBe('5');

  widgetApi.mockSendStateEvent(powerEvent({ events_default: 1 }));
  expect(await vote('8', '$round')).toBe(false);
  expect(sendRoomEvent).toHaveBeenCalledTimes(1);

  widgetApi.mockSendStateEvent(powerEvent({}));
  expect(await vote('8', '$round')).toBe(true);
  expect(sendRoomEvent).toHaveBeenCalledTimes(2);
});

it('only votes in the displayed active round and preserves its identity after label edits', async () => {
  const sendRoomEvent = vi.spyOn(widgetApi, 'sendRoomEvent');
  widgetApi.mockSendStateEvent(powerEvent({}));
  expect(await store.getState().vote('5', '$round')).toBe(false);

  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  expect(await store.getState().vote('5', '$previous-round')).toBe(false);
  expect(sendRoomEvent).not.toHaveBeenCalled();

  widgetApi.mockSendStateEvent({
    ...roundEvent('$edited', true, 2),
    content: { active: true, label: 'Updated topic', round_id: '$round' },
  });
  expect(await store.getState().vote('5', '$round')).toBe(true);
  expect(sendRoomEvent).toHaveBeenCalledExactlyOnceWith(PLANNING_POKER_CARD_EVENT, {
    value: '5',
    'm.relates_to': { rel_type: 'm.reference', event_id: '$round' },
  });

  widgetApi.mockSendStateEvent({
    ...roundEvent('$closed', false, 3),
    content: { active: false, round_id: '$round' },
  });
  expect(await store.getState().vote('8', '$round')).toBe(false);
  expect(sendRoomEvent).toHaveBeenCalledTimes(1);
});

it('propagates failed vote sends without adding a card', async () => {
  widgetApi.mockSendStateEvent(powerEvent({}));
  widgetApi.mockSendStateEvent(roundEvent('$round', true, 1));
  widgetApi.sendRoomEvent.mockRejectedValueOnce(new Error('Send failed'));

  await expect(store.getState().vote('5', '$round')).rejects.toThrow('Send failed');
  expect(store.getState().cards).toEqual([]);
});
