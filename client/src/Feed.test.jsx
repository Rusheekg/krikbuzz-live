import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import Feed from './Feed.jsx';
import { emptyFeed } from './feed.js';

const ball = seq => ({
  seq, cycle: 1, innings: 1, over_no: 1, ball_in_over: seq, batter: 'Arin Vale', bowler: 'Zev Alder',
  batter_runs: 4, extra_type: null, extra_runs: 0, is_wicket: false, legal: true,
});

describe('Feed', () => {
  it('shows loading, empty and error states', () => {
    const { rerender } = render(<Feed feed={emptyFeed} status="connecting" onRetry={() => {}} />);
    expect(screen.getByText(/loading recent balls/i)).toBeInTheDocument();
    rerender(<Feed feed={emptyFeed} status="live" onRetry={() => {}} />);
    expect(screen.getByText(/no balls yet/i)).toBeInTheDocument();
    rerender(<Feed feed={emptyFeed} status="reconnecting" onRetry={() => {}} />);
    expect(screen.getByText(/reconnecting from the last ball/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry now/i })).toBeInTheDocument();
  });

  it('renders one list item per ball, newest first, and is not a live region', () => {
    render(<Feed feed={{ ...emptyFeed, balls: [ball(1), ball(2)] }} status="live" onRetry={() => {}} />);
    const list = screen.getByRole('list', { name: /ball by ball/i });
    expect(list).not.toHaveAttribute('aria-live');
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('0.2');
    expect(items[0]).toHaveTextContent('Zev Alder to Arin Vale');
    expect(items[0]).toHaveTextContent('Four');
  });
});
