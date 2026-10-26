import { STATE_EVENT_POWER_LEVELS } from '@matrix-widget-toolkit/api';
import { WidgetApiMockProvider } from '@matrix-widget-toolkit/react';
import { mockWidgetApi, type MockedWidgetApi } from '@matrix-widget-toolkit/testing';
import { createInstance } from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, expect, it } from 'vite-plus/test';
import { createStore } from 'zustand/vanilla';

import {
  PLANNING_POKER_CARD_EVENT,
  PLANNING_POKER_CARD_VALUES,
} from '../events/planning-poker-card';
import de from '../locales/de/translation.json';
import en from '../locales/en/translation.json';
import { createPlanningPokerStore, type PlanningPokerStore } from '../stores/planning-poker-store';
import { ActivePlanningPokerRound } from './active-planning-poker-round';

const translations = createInstance();
let widgetApi: MockedWidgetApi;
let store: PlanningPokerStore;
let disconnect: () => void;

beforeAll(async () => {
  await translations.init({
    lng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
  });
});

beforeEach(() => {
  widgetApi = mockWidgetApi();
  store = createPlanningPokerStore(widgetApi);
  disconnect = store.getState().connect();
});

afterEach(() => {
  disconnect();
  widgetApi.stop();
});

const setVotingPermission = (allowed: boolean) => {
  widgetApi.mockSendStateEvent({
    type: STATE_EVENT_POWER_LEVELS,
    event_id: '$power',
    room_id: '!room-id:example.com',
    sender: '@user-id:example.com',
    state_key: '',
    origin_server_ts: 1,
    content: { events: { [PLANNING_POKER_CARD_EVENT]: allowed ? 0 : 50 } },
  });
};

const renderRound = () =>
  renderToStaticMarkup(
    createElement(
      WidgetApiMockProvider,
      { value: widgetApi },
      createElement(
        I18nextProvider,
        { i18n: translations },
        createElement(ActivePlanningPokerRound, {
          // Server rendering reads Zustand's initial snapshot rather than its current state.
          planningPokerStore: createStore(() => store.getState()),
          roundId: '$round',
        }),
      ),
    ),
  );

it.each([
  ['en', "You don't have permission in this room to vote in planning poker rounds."],
  ['de', 'Du hast in diesem Raum keine Berechtigung, in Planning-Poker-Runden abzustimmen.'],
])('disables all vote cards and explains the missing permission in %s', async (language, text) => {
  await translations.changeLanguage(language);
  setVotingPermission(false);
  const html = renderRound();
  const buttons = html.match(/<button\b[^>]*>/g) ?? [];

  expect(buttons).toHaveLength(PLANNING_POKER_CARD_VALUES.length);
  expect(buttons.every((button) => button.includes('disabled=""'))).toBe(true);
  expect(html).toContain(text.replace(/'/g, '&#x27;'));
  expect(html).toContain('text-align:center');
});

it('enables voting independently of round management and reacts to permission changes', async () => {
  await translations.changeLanguage('en');
  for (const allowed of [true, false, true]) {
    setVotingPermission(allowed);
    const html = renderRound();
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];

    expect(store.getState().canModifyRounds).toBe(false);
    expect(buttons).toHaveLength(PLANNING_POKER_CARD_VALUES.length);
    expect(buttons.every((button) => button.includes('disabled=""') === !allowed)).toBe(true);
    expect(html.includes('You don&#x27;t have permission in this room to vote')).toBe(!allowed);
  }
});
