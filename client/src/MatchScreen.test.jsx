import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { signOut } from './authStore.js';

const match = {
  id: 'demo', status: 'live', cycle: 3, innings: 2, runs: 142, wickets: 4, legal_balls: 99, target: 169,
  latest_seq: 500, batting_team_id: 'tigers', bowling_team_id: 'lions', batting_team: 'Tigers', bowling_team: 'Lions',
};
const state = {
  status: 'live', cycle: 3, innings: 2, latest_seq: 500,
  batters: [{ name: 'Arin Vale', runs: 54, balls: 38, on_strike: true }, { name: 'Niko Thorne', runs: 12, balls: 9, on_strike: false }],
  bowler: { name: 'Zev Alder', overs: '3.3', runs: 28, wickets: 2 },
  innings_scores: [
    { innings: 1, team_id: 'lions', runs: 168, wickets: 7, overs: '20.0' },
    { innings: 2, team_id: 'tigers', runs: 142, wickets: 4, overs: '16.3' },
  ],
};
const ok = body => ({ ok: true, status: 200, json: async () => body });

class FakeSocket {
  static all = [];
  constructor(url) { this.url = url; FakeSocket.all.push(this); }
  close() { this.closed = true; }
}

function mockServer() {
  const routes = {
    '/api/matches': () => ok({ matches: [match] }),
    '/state': () => ok({ state }),
    '/balls': () => ok({ balls: [], next_since: 470 }),
    '/chat': () => ok({ messages: [] }),
    '/leaderboard': () => ok({ leaderboard: [] }),
    '/prediction-target': () => ok({ target: { cycle: 3, innings: 2, over: 18 } }),
    '/ask': () => ok({ answer: 'Arin Vale is the top scorer with 54 runs.', grounded: true }),
  };
  vi.stubGlobal('fetch', vi.fn(async url => {
    const path = String(url).split('?')[0];
    const key = Object.keys(routes).find(k => path === k || path.endsWith(k));
    if (!key) throw new Error(`unmocked ${url}`);
    return routes[key]();
  }));
}

beforeEach(() => {
  signOut();
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  mockServer();
  location.hash = '#/match/demo';
});
afterEach(() => {
  vi.unstubAllGlobals();
  location.hash = '';
});

describe('Match screen offline', () => {
  it('reloads offline with the last scorecard, labelled, with no live socket', async () => {
    localStorage.clear();
    const first = render(<App />);
    await screen.findByRole('rowheader', { name: /Arin Vale, on strike/ });
    first.unmount();
    FakeSocket.all = [];
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    render(<App />);
    expect(await screen.findByText(/Offline, last updated .*Scores are not live/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Lions v Tigers' })).toBeInTheDocument();
    expect(screen.getByText('142/4')).toBeInTheDocument();
    expect(screen.getByText(/Arin Vale\*/)).toBeInTheDocument();
    expect(screen.getByText(/Zev Alder/)).toBeInTheDocument();
    expect(screen.queryByText(/Live: updates/)).toBeNull();
    expect(FakeSocket.all).toHaveLength(0);
    expect(Object.keys(localStorage).filter(k => /auth/.test(k))).toHaveLength(0);
  });

  it('builds the offline card from the newest saved state, not an older match list', async () => {
    localStorage.clear();
    localStorage.setItem('krikbuzz.lastScores', JSON.stringify({ at: 1000, matches: [{ ...match, innings: 1, target: null, runs: 11, wickets: 0, legal_balls: 8, latest_seq: 8 }] }));
    localStorage.setItem('krikbuzz.lastState.demo', JSON.stringify({ at: 2000, state: {
      ...state, innings: 1, latest_seq: 14,
      innings_scores: [{ innings: 1, team_id: 'tigers', runs: 16, wickets: 1, overs: '2.2' }],
    } }));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    render(<App />);
    expect(await screen.findByText('16/1')).toBeInTheDocument();
    expect(screen.queryByText('11/0')).toBeNull();
    expect(screen.getByText(/Arin Vale\*/)).toBeInTheDocument();
    expect(screen.getByText(/Offline, last updated/).textContent).toContain(new Date(2000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  });
});

describe('Match screen result', () => {
  const keep = { ...match };
  const keepState = { ...state };
  const finished = (first, second) => {
    state.status = 'intermission';
    state.batters = [];
    state.bowler = null;
    state.innings_scores = [{ innings: 1, team_id: 'tigers', ...first }, { innings: 2, team_id: 'lions', ...second }];
    Object.assign(match, { status: 'intermission', innings: 2, batting_team_id: 'lions', bowling_team_id: 'tigers', batting_team: 'Lions', bowling_team: 'Tigers', runs: second.runs, wickets: second.wickets });
  };
  afterEach(() => { Object.assign(match, keep); Object.assign(state, keepState); });

  it('names the winner by wickets without a match_end message', async () => {
    finished({ runs: 105, wickets: 10, overs: '18.0' }, { runs: 107, wickets: 5, overs: '15.0' });
    render(<App />);
    expect(await screen.findByText(/Match over: Lions won by 5 wickets\./)).toBeInTheDocument();
  });

  it('names the winner by runs', async () => {
    finished({ runs: 120, wickets: 6, overs: '20.0' }, { runs: 110, wickets: 10, overs: '19.0' });
    render(<App />);
    expect(await screen.findByText(/Match over: Tigers won by 10 runs\./)).toBeInTheDocument();
  });
});

describe('Match screen', () => {
  it('shows the hero: fixed team order, chase, batters, bowler', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Lions v Tigers' })).toBeInTheDocument();
    const teams = within(await screen.findByRole('list', { name: 'Innings scores' })).getAllByRole('listitem');
    expect(teams[0]).toHaveTextContent('Lions');
    expect(teams[1]).toHaveTextContent(/Tigers\s*Batting\s*142\/4/);
    expect(document.querySelector('.equation-line')).toHaveTextContent('Tigers need 27 runs from 21 balls');
    expect(await screen.findByRole('rowheader', { name: /Arin Vale, on strike/ })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'Zev Alder' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Score summary' })).toHaveTextContent(/Target\s*169/);
  });

  it('drops the boundary moment as soon as the next ball arrives', async () => {
    render(<App />);
    await screen.findByRole('list', { name: 'Innings scores' });
    const send = (seq, batter_runs) => act(() => FakeSocket.all[0].onmessage({ data: JSON.stringify({
      type: 'ball', seq, cycle: 3, innings: 2, over_no: 17, ball_in_over: seq - 500, batter: 'Arin Vale',
      bowler: 'Zev Alder', batter_runs, extra_type: null, extra_runs: 0, is_wicket: false, legal: true,
    }) }));
    send(501, 6);
    expect(document.querySelector('.moment')).toHaveTextContent('Six');
    send(502, 1);
    expect(document.querySelector('.moment')).toBeNull();
  });

  it('has keyboard tabs that keep typed text, answers and the one WebSocket', async () => {
    render(<App />);
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map(t => t.textContent)).toEqual(['Live', 'Predict', 'Chat', 'Ask']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs.map(t => t.tabIndex)).toEqual([0, -1, -1, -1]);
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tabs[0].id);

    tabs[0].focus();
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[1]).toHaveFocus();
    fireEvent.keyDown(tabs[1], { key: 'End' });
    expect(tabs[3]).toHaveFocus();
    fireEvent.keyDown(tabs[3], { key: 'ArrowRight' });
    expect(tabs[0]).toHaveFocus();
    fireEvent.keyDown(tabs[0], { key: 'ArrowLeft' });
    expect(tabs[3]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', tabs[3].getAttribute('aria-controls'));

    fireEvent.click(screen.getByRole('button', { name: 'Who is the top scorer?' }));
    expect(await screen.findByText('Arin Vale is the top scorer with 54 runs.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/your question/i), { target: { value: 'What is the run rate?' } });

    fireEvent.click(tabs[2]);
    expect(screen.getByRole('heading', { name: 'Fan chat' })).toBeVisible();
    fireEvent.keyDown(tabs[2], { key: 'Home' });
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(tabs[3]);
    expect(screen.getByLabelText(/your question/i)).toHaveValue('What is the run rate?');
    expect(screen.getByText('Arin Vale is the top scorer with 54 runs.')).toBeInTheDocument();
    expect(FakeSocket.all).toHaveLength(1);
    expect(FakeSocket.all[0].closed).toBeUndefined();
  });

  it('opens log in as a modal sheet that traps focus, closes on Escape and returns focus', async () => {
    render(<App />);
    await screen.findAllByRole('tab');
    const opener = screen.getAllByRole('button', { name: 'Log in' })[0];
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Log in' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(document.getElementById('app-shell')).toHaveAttribute('inert');
    const email = within(dialog).getByLabelText('Email');
    await waitFor(() => expect(email).toHaveFocus());

    const close = within(dialog).getByRole('button', { name: 'Close' });
    const last = within(dialog).getByRole('button', { name: 'Sign up' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();

    fireEvent.click(last); // switches to sign up inside the same sheet
    expect(await screen.findByRole('dialog', { name: 'Sign up' })).toBeInTheDocument();
    act(() => { fireEvent.keyDown(document.activeElement, { key: 'Escape' }); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.getElementById('app-shell')).not.toHaveAttribute('inert');
    expect(opener).toHaveFocus();
  });
});
