import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import Feed from './Feed.jsx';
import ScoreBar from './ScoreBar.jsx';
import { emptyFeed } from './feed.js';

const ball = (seq, extra = {}) => ({
  seq, cycle: 1, innings: 1, over_no: 1, ball_in_over: seq, batter: 'Arin Vale', bowler: 'Zev Alder',
  batter_runs: 4, extra_type: null, extra_runs: 0, is_wicket: false, legal: true, ...extra,
});
const match = { batting_team_id: 'tigers', bowling_team_id: 'lions', batting_team: 'Tigers', bowling_team: 'Lions', innings: 1, cycle: 1 };

describe('Feed', () => {
  it('shows loading and empty states', () => {
    const { rerender } = render(<Feed feed={emptyFeed} status="connecting" />);
    expect(screen.getByText(/loading recent balls/i)).toBeInTheDocument();
    rerender(<Feed feed={emptyFeed} status="live" />);
    expect(screen.getByText(/no balls yet/i)).toBeInTheDocument();
    rerender(<Feed feed={emptyFeed} status="reconnecting" />);
    expect(screen.getByText(/loading recent balls/i)).toBeInTheDocument();
  });

  it('renders one list item per ball, newest first, inside its over, and is not a live region', () => {
    const { container } = render(<Feed feed={{ ...emptyFeed, balls: [ball(1), ball(2)] }} status="live" />);
    const list = screen.getByRole('list', { name: /ball by ball commentary/i });
    expect(list).not.toHaveAttribute('aria-live');
    expect(container.querySelector('[aria-live]')).toBeNull();
    const items = within(screen.getByRole('list', { name: 'Over 1 balls' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('0.2');
    expect(items[0]).toHaveTextContent('Zev Alder to Arin Vale');
    expect(items[0]).toHaveTextContent('Four');
  });

  it('groups by match, innings and over with headings, newest first, and shows commentary', () => {
    const balls = [
      ball(1, { over_no: 20, ball_in_over: 6, batter_runs: 1 }),
      ball(2, { innings: 2, over_no: 1, ball_in_over: 1, batter_runs: 0, is_wicket: true, bowler: 'Kavi Brook', batter: 'Zev Alder' }),
      ball(3, { innings: 2, over_no: 1, ball_in_over: 1, batter_runs: 0, extra_type: 'wide', extra_runs: 1, legal: false, bowler: 'Kavi Brook', batter: 'Remy Finch' }),
      ball(4, { innings: 2, over_no: 1, ball_in_over: 2, batter_runs: 6, bowler: 'Kavi Brook', batter: 'Remy Finch', commentary: { text: 'Launched into the stands.', source: 'llm' } }),
    ];
    render(<Feed feed={{ ...emptyFeed, balls }} status="live" match={match} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Match 1' })).toBeInTheDocument();
    const innings = screen.getAllByRole('heading', { level: 4 }).map(h => h.textContent);
    expect(innings).toEqual(['Innings 2 · Lions batting', 'Innings 1 · Tigers batting']);
    const overs = screen.getAllByRole('heading', { level: 5 });
    expect(overs[0]).toHaveTextContent(/Over 1.*Kavi Brook.*This over · 7 so far/);
    expect(overs[1]).toHaveTextContent(/Over 20.*Earlier balls not shown/);
    const firstOver = within(screen.getByRole('list', { name: 'Over 1 balls' })).getAllByRole('listitem');
    expect(firstOver.map(li => li.dataset.seq)).toEqual(['4', '3', '2']);
    expect(firstOver[0]).toHaveTextContent('Launched into the stands.');
    expect(firstOver[2]).toHaveTextContent('Wicket');
  });
});

describe('ScoreBar', () => {
  const model = {
    ended: false, batting: { name: 'Lions', tone: 'amber' },
    scoreboard: { runs: 142, wickets: 4, overs: '16.3', run_rate: 8.6, target: 169, required_rate: 7.71 },
    chase: { target: 169, need: 27, ballsLeft: 21, rrr: 7.714 },
  };

  it('shows live status, batting team, score, overs, target and required rate', () => {
    render(<ScoreBar model={model} status="live" onRetry={() => {}} />);
    const bar = screen.getByRole('region', { name: 'Score summary' });
    expect(bar).toHaveTextContent('Live');
    expect(bar).toHaveTextContent('Lions');
    expect(bar).toHaveTextContent('142/4');
    expect(bar).toHaveTextContent('16.3');
    expect(bar).toHaveTextContent(/Target\s*169/);
    expect(bar).toHaveTextContent(/RRR\s*7\.71/);
  });

  it('shows the current rate outside a chase and a reconnecting notice with retry', () => {
    const onRetry = vi.fn();
    render(<ScoreBar model={{ ...model, chase: null }} status="reconnecting" onRetry={onRetry} />);
    expect(screen.getByRole('region', { name: 'Score summary' })).toHaveTextContent(/CRR\s*8\.60/);
    expect(screen.getByText(/reconnecting from the last ball/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry now/i }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
