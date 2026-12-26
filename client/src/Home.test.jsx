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

it('labels the saved scorecard as offline when the network is down, and recovers', async () => {
  vi.useFakeTimers();
  localStorage.clear();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(reply(row()))
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(reply(row({ runs: 30 })));
  vi.stubGlobal('fetch', fetchMock);
  render(<Home />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.queryByText(/Offline, last updated/)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.getByText(/Offline, last updated .*Scores are not live/)).toBeInTheDocument();
  expect(screen.queryByText('Live')).toBeNull();
  expect(screen.getByText('10/0')).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.queryByText(/Offline, last updated/)).toBeNull();
  expect(screen.getByText('30/0')).toBeInTheDocument();
});

it('opens offline with the last scorecard a previous visit saved, never auth data', async () => {
  localStorage.clear();
  localStorage.setItem('krikbuzz.lastScores', JSON.stringify({ at: Date.now(), matches: [row()] }));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
  render(<Home />);
  expect(await screen.findByText(/Offline, last updated/)).toBeInTheDocument();
  expect(screen.getByText('10/0')).toBeInTheDocument();
  expect(localStorage.getItem('krikbuzz.lastScores')).not.toMatch(/token|password/i);
});

it('shows the error state when offline with nothing saved', async () => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
  render(<Home />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load matches');
});
