import { useWidgetApi } from '@matrix-widget-toolkit/react';
import { Box, Button, Typography } from '@mui/material';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';

import { PLANNING_POKER_CARD_VALUES } from '../events/planning-poker-card';
import type { PlanningPokerStore } from '../stores/planning-poker-store';
import { PlanningPokerCards } from './planning-poker-cards';

type ActivePlanningPokerRoundProps = {
  planningPokerStore: PlanningPokerStore;
  roundId: string;
};

export const ActivePlanningPokerRound: React.FC<ActivePlanningPokerRoundProps> = ({
  planningPokerStore,
  roundId,
}) => {
  const widgetApi = useWidgetApi();
  const { t } = useTranslation();
  const cards = useStore(planningPokerStore, (state) => state.cards);
  const joinedMemberCount = useStore(planningPokerStore, (state) => state.joinedMemberCount);
  const canVote = useStore(planningPokerStore, (state) => state.canVote);
  const myCard = cards.find((c) => c.sender === widgetApi.widgetParameters.userId);
  const sendCardElements = PLANNING_POKER_CARD_VALUES.map((value) => {
    return (
      <Button
        key={value}
        onClick={() => void planningPokerStore.getState().vote(value, roundId)}
        disabled={!canVote}
        variant={myCard?.value === value ? 'contained' : 'outlined'}
      >
        {value}
      </Button>
    );
  });

  return (
    <>
      <Box sx={{ marginBottom: '16px' }}>
        <Box sx={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>{sendCardElements}</Box>
        {!canVote && (
          <Typography variant='body2' color='text.secondary' align='center' sx={{ mt: 1 }}>
            {t('info.noVotePermission')}
          </Typography>
        )}
      </Box>
      <PlanningPokerCards cards={cards} joinedMemberCount={joinedMemberCount} />
    </>
  );
};
