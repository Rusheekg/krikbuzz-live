import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Home from './Home.jsx';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('shows the header eyebrow and lede', () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  render(<Home />);
  expect(screen.getByText('Cricket')).toBeInTheDocument();
  expect(screen.getByText('Ball-by-ball scores, over predictions, fan chat, and answers to your match questions.')).toBeInTheDocument();
});

const row = extra => ({
  id: 'demo', status: 'live', cycle: 1, innings: 1, runs: 10, wickets: 0, legal_balls: 12, target: null,
  batting_team_id: 'a', bowling_team_id: 'b', batting_team: 'Lions', bowling_team: 'Tigers', ...extra,
});
const reply = m => ({ ok: true, status: 200, json: async () => ({ matches: [m] }) });

it('refreshes the card while open, and keeps it if a refresh fails', async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(reply(row()))
    .mockResolvedValueOnce(reply(row({ innings: 2, runs: 4, legal_balls: 3, target: 150, batting_team_id: 'b', batting_team: 'Tigers', bowling_team_id: 'a', bowling_team: 'Lions' })))
    .mockRejectedValueOnce(new TypeError('offline'));
  vi.stubGlobal('fetch', fetchMock);
  render(<Home />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText(/Innings 1/)).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.getByText(/Innings 2/)).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.getByText(/Innings 2/)).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});
