import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SummaryCard from './SummaryCard.jsx';

const summary = {
  cycle: 1, innings: 1, team: 'Tigers', score: { runs: 13, wickets: 1, overs: '1.4' },
  summary: 'Tigers finished on 13/1 after 1.4 overs.', source: 'llm',
  highlights: ['Arin Vale top scored with 10 runs from 2 balls.', 'Over 1 was the biggest, with 11 runs.'],
};
const reply = body => vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ summary: body }) }));
afterEach(() => vi.unstubAllGlobals());

it('shows the summary, highlights and an AI label, and refetches when the innings changes', async () => {
  const fetch = reply(summary);
  vi.stubGlobal('fetch', fetch);
  const props = { matchId: 'demo', cycle: 1, innings: 1, status: 'live' };
  const { rerender } = render(<SummaryCard {...props} />);
  expect(await screen.findByRole('heading', { name: /innings 1 summary/i })).toBeInTheDocument();
  expect(screen.getByText(summary.summary)).toBeInTheDocument();
  expect(screen.getByRole('list', { name: 'Highlights' }).children).toHaveLength(2);
  expect(screen.getByText('(written by AI)')).toBeInTheDocument();
  expect(fetch.mock.calls[0][0]).toBe('/api/matches/demo/summary');
  rerender(<SummaryCard {...props} innings={2} />);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
});

it('renders no card when there is no summary and does not break on an error', async () => {
  const fetch = reply(null);
  vi.stubGlobal('fetch', fetch);
  const { container, rerender } = render(<SummaryCard matchId="demo" cycle={1} innings={1} status="live" />);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
  rerender(<SummaryCard matchId="demo" cycle={1} innings={2} status="live" />);
  await waitFor(() => expect(fetch.mock.calls.length).toBe(1));
  expect(container).toBeEmptyDOMElement();
});
