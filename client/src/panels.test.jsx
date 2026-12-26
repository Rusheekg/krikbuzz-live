import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Predictions from './Predictions.jsx';
import Chat from './Chat.jsx';
import Ask from './Ask.jsx';
import Leaderboard from './Leaderboard.jsx';
import Announcer from './Announcer.jsx';
import AuthPanel from './AuthPanel.jsx';
import { createBus } from './bus.js';
import { getSnapshot, openPanel, signIn, signOut } from './authStore.js';

const session = { token: 't0ken', user: { id: 'u1', name: 'Asha', email: 'a@x.test', role: 'fan' } };
const ok = body => ({ ok: true, status: 200, json: async () => body });
const fail = (status, body) => ({ ok: false, status, json: async () => body });
const spoken = region => region.textContent.replace(/​/g, '');

// Routes: 'METHOD path-suffix' -> response or function returning one.
function mockFetch(routes) {
  const fn = vi.fn(async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${String(url).replace('/api/matches/demo', '')}`;
    const route = routes[key];
    if (route === undefined) throw new Error(`unmocked ${key}`);
    return typeof route === 'function' ? route(init) : route;
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => signOut());
afterEach(() => vi.unstubAllGlobals());

describe('Predictions', () => {
  const target = { target: { cycle: 1, innings: 1, over: 4 } };

  it('asks logged-out visitors to log in instead of showing live controls', async () => {
    mockFetch({ 'GET /prediction-target': ok(target) });
    render(<Predictions matchId="demo" bus={createBus()} resyncs={0} />);
    expect(await screen.findByText(/log in to predict/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '6–10' })).toBeDisabled();
    expect(screen.getByText('Locks at the first ball of over 4.')).toBeInTheDocument();
  });

  it('labels the target over with an ordinal and notes partial-over scoring', async () => {
    mockFetch({ 'GET /prediction-target': ok({ target: { cycle: 1, innings: 1, over: 19 } }) });
    render(<Predictions matchId="demo" bus={createBus()} resyncs={0} />);
    expect(await screen.findByText(/19th over/)).toBeInTheDocument();
    expect(screen.getByText(/innings ends mid-over.*scored on the runs made/i)).toBeInTheDocument();
  });

  it('explains a duplicate 409 in plain words', async () => {
    signIn(session);
    mockFetch({
      'GET /prediction-target': ok(target),
      'GET /predictions': ok({ predictions: [] }),
      'POST /predictions': fail(409, { error: 'Duplicate prediction', code: 'duplicate' }),
    });
    render(<Predictions matchId="demo" bus={createBus()} resyncs={0} />);
    fireEvent.click(await screen.findByRole('button', { name: '6–10 runs' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already predicted this over/i);
  });

  it('explains a locked 409 in plain words', async () => {
    signIn(session);
    mockFetch({
      'GET /prediction-target': ok(target),
      'GET /predictions': ok({ predictions: [] }),
      'POST /predictions': fail(409, { error: 'Prediction locked', code: 'locked' }),
    });
    render(<Predictions matchId="demo" bus={createBus()} resyncs={0} />);
    fireEvent.click(await screen.findByRole('button', { name: '0–5 runs' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/over has already started.*locked/i);
  });

  it('shows open, locked and scored states with points', async () => {
    signIn(session);
    const base = { id: '1', cycle: 1, innings: 1, over_no: 4, bucket: '6-10', actual_runs: null, points: null };
    const bus = createBus();
    let rows = [{ ...base, status: 'open' }];
    mockFetch({ 'GET /prediction-target': ok(target), 'GET /predictions': () => ok({ predictions: rows }) });
    render(<Predictions matchId="demo" bus={bus} resyncs={0} />);
    expect((await screen.findAllByText(/locked in and cannot be changed/i)).length).toBeGreaterThan(0);
    // Saved picks show a closed padlock: the shackle path ends with a vertical return to the body.
    expect(document.querySelector('.status-open .shackle')).toHaveAttribute('d', expect.stringMatching(/v4$/));
    rows = [{ ...base, status: 'locked' }];
    act(() => bus.emit({ type: 'ball', cycle: 1, innings: 1, over_no: 4 }));
    await waitFor(() => expect(screen.getAllByText(/locked\. the over has started/i).length).toBeGreaterThan(0));
    rows = [{ ...base, status: 'scored', actual_runs: 7, points: 10 }];
    act(() => bus.emit({ type: 'over_scored', cycle: 1, innings: 1, over_no: 4, runs: 7, bucket: '6-10' }));
    await waitFor(() => expect(screen.getAllByText(/scored: 10 points\. the over had 7 runs/i).length).toBeGreaterThan(0));
  });
});

describe('Chat', () => {
  const history = { messages: [{ id: 1, user: 'Ben', text: 'Hi all', created_at: new Date().toISOString() }] };

  it('lets logged-out visitors read but asks them to log in to send', async () => {
    mockFetch({ 'GET /chat': ok(history) });
    render(<Chat matchId="demo" bus={createBus()} resyncs={0} />);
    expect(await screen.findByText('Hi all')).toBeInTheDocument();
    expect(screen.getByText(/log in to chat/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/your message/i)).toBeNull();
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
  });

  it('shows plain messages for 429 and 422 and keeps the text', async () => {
    signIn(session);
    const post = vi.fn()
      .mockResolvedValueOnce(fail(429, { error: 'Rate limit exceeded' }))
      .mockResolvedValueOnce(fail(422, { error: 'Abusive message' }));
    mockFetch({ 'GET /chat': ok(history), 'POST /chat': () => post() });
    render(<Chat matchId="demo" bus={createBus()} resyncs={0} />);
    const box = await screen.findByLabelText(/your message/i);
    fireEvent.change(box, { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/too fast/i);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/looks abusive/i));
    expect(box).toHaveValue('hello');
  });

  it('adds sent and received messages once, even when both arrive', async () => {
    signIn(session);
    const bus = createBus();
    mockFetch({
      'GET /chat': ok(history),
      'POST /chat': ok({ message: { id: 2, text: 'hello', created_at: new Date().toISOString() } }),
    });
    render(<Chat matchId="demo" bus={bus} resyncs={0} />);
    fireEvent.change(await screen.findByLabelText(/your message/i), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('hello');
    act(() => bus.emit({ type: 'chat', id: 2, user: 'Asha', text: 'hello', created_at: new Date().toISOString() }));
    act(() => bus.emit({ type: 'chat', id: 3, user: 'Ben', text: 'again', created_at: new Date().toISOString() }));
    expect(screen.getAllByText('hello')).toHaveLength(1);
    expect(screen.getByText('again')).toBeInTheDocument();
  });

  it('reloads history on resync without duplicating', async () => {
    mockFetch({ 'GET /chat': ok(history) });
    const bus = createBus();
    const { rerender } = render(<Chat matchId="demo" bus={bus} resyncs={0} />);
    await screen.findByText('Hi all');
    rerender(<Chat matchId="demo" bus={bus} resyncs={1} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText('Hi all')).toHaveLength(1);
  });
});

describe('Ask', () => {
  it('marks a grounded answer and clearly refuses an unsupported question', async () => {
    mockFetch({
      'POST /ask': init => (JSON.parse(init.body).question === 'Who wins?'
        ? ok({ answer: "I can't answer that from the match data. You can ask about the top scorer or the score.", grounded: false })
        : ok({ answer: 'Arin Vale has 31 runs.', grounded: true })),
    });
    render(<Ask matchId="demo" />);
    fireEvent.click(screen.getByRole('button', { name: 'Who is the top scorer?' }));
    expect(await screen.findByText('Arin Vale has 31 runs.')).toBeInTheDocument();
    expect(screen.getByText(/^Grounded:/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/your question/i), { target: { value: 'Who wins?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(/You can ask about the top scorer/i)).toBeInTheDocument();
    expect(screen.getByText(/^Not grounded/)).toBeInTheDocument();
  });

  it('explains an empty question and the rate limit', async () => {
    mockFetch({ 'POST /ask': fail(429, { error: 'Rate limit exceeded' }) });
    render(<Ask matchId="demo" />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(/type a question first/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/your question/i), { target: { value: 'score' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(/too many questions/i)).toBeInTheDocument();
  });
});

describe('Voice ask', () => {
  let heard;
  let synth;
  class FakeRecognition {
    constructor() { heard = this; }
    start() {}
    abort() { this.aborted = true; }
  }
  const say = (transcript, isFinal = true) =>
    act(async () => heard.onresult({ results: [Object.assign([{ transcript }], { isFinal })] }));
  const NOTHING = 'Nothing was heard. Try again, or use the keyboard mic.';
  const status = () => screen.getByTestId('voice-status');
  const mic = () => screen.getByRole('button', { name: 'Ask by voice' });
  const answer = { answer: 'Arin Vale has 31 runs.', grounded: true };
  const audio = () => act(() => heard.onaudiostart());
  const later = ms => act(() => vi.advanceTimersByTime(ms));

  beforeEach(() => {
    heard = null;
    synth = { speak: vi.fn(), cancel: vi.fn() };
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    vi.stubGlobal('speechSynthesis', synth);
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(text) { this.text = text; } });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('hides the mic when the browser has no speech recognition', () => {
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    render(<Ask matchId="demo" />);
    expect(screen.queryByRole('button', { name: 'Ask by voice' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled();
  });

  it('fills and submits the question, reads the answer and can be stopped', async () => {
    const fetch = mockFetch({ 'POST /ask': ok(answer) });
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    expect(heard.lang).toBe('en-IN');
    expect(status()).toHaveTextContent('Starting mic');
    audio();
    expect(status()).toHaveTextContent('Listening');
    expect(status()).not.toHaveTextContent('Starting');
    await say('who is the top scorer');
    expect(screen.getByLabelText(/your question/i)).toHaveValue('who is the top scorer');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ question: 'who is the top scorer' });
    expect(synth.speak.mock.calls[0][0].text).toBe(answer.answer);
    synth.cancel.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Stop reading' }));
    expect(synth.cancel).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Stop reading' })).toBeNull();
  });

  it('never reads typed questions aloud', async () => {
    mockFetch({ 'POST /ask': ok(answer) });
    render(<Ask matchId="demo" />);
    fireEvent.change(screen.getByLabelText(/your question/i), { target: { value: 'score' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(answer.answer)).toBeInTheDocument();
    expect(synth.speak).not.toHaveBeenCalled();
  });

  it.each([
    ['not-allowed', /permission was denied/i],
    ['no-speech', /nothing was heard/i],
    ['audio-capture', /no microphone/i],
    ['network', /voice input did not work/i],
  ])('explains a %s error', (error, message) => {
    vi.useFakeTimers();
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    audio();
    later(2000);
    act(() => heard.onerror({ error }));
    expect(heard.onend).toBeNull();
    expect(screen.getByTestId('voice-status')).toHaveTextContent(message);
    expect(mic()).toBeEnabled();
  });

  it('takes two questions in a row, each with a new recognition and a cleared box', async () => {
    const fetch = mockFetch({ 'POST /ask': ok(answer) });
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    const first = heard;
    await say('top scorer');
    expect(first.aborted).toBe(true);
    expect(first.onresult).toBeNull();
    fireEvent.click(mic());
    expect(heard).not.toBe(first);
    expect(screen.getByLabelText(/your question/i)).toHaveValue('');
    expect(screen.queryByText(answer.answer)).toBeNull();
    await say('score');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ question: 'score' });
    expect(screen.getByText(answer.answer)).toBeInTheDocument();
  });

  it('shows words while speaking and submits them once if no final result comes', async () => {
    const fetch = mockFetch({ 'POST /ask': ok(answer) });
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    expect(heard.interimResults).toBe(true);
    await say('what is the', false);
    expect(screen.getByLabelText(/your question/i)).toHaveValue('what is the');
    await say('what is the score', false);
    expect(fetch).not.toHaveBeenCalled();
    const { onend } = heard;
    await act(async () => onend());
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ question: 'what is the score' });
  });

  it.each([
    ['ends with no result', rec => rec.onend()],
    ['is aborted by the browser', rec => rec.onerror({ error: 'aborted' })],
    ['is stopped by the user', () => fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }))],
  ])('says nothing was heard when listening %s', (_, finish) => {
    vi.useFakeTimers();
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    audio();
    later(2000);
    act(() => { finish(heard); });
    expect(status()).toHaveTextContent(NOTHING);
    expect(mic()).toBeEnabled();
  });

  it('gives up 8 seconds after the microphone starts', () => {
    vi.useFakeTimers();
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    later(3000);
    audio();
    later(7999);
    expect(status()).toHaveTextContent('Listening');
    later(1);
    expect(status()).toHaveTextContent(NOTHING);
    expect(heard.aborted).toBe(true);
  });

  it('says so when the microphone never starts', () => {
    vi.useFakeTimers();
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    later(4999);
    expect(status()).toHaveTextContent('Starting mic');
    later(1);
    expect(status()).toHaveTextContent(/microphone did not start/i);
    expect(mic()).toBeEnabled();
  });

  it('submits once after 1.5 seconds without new words', async () => {
    vi.useFakeTimers();
    const fetch = mockFetch({ 'POST /ask': ok(answer) });
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    audio();
    await say('what is the', false);
    later(1000);
    await say('what is the score', false);
    later(1499);
    expect(fetch).not.toHaveBeenCalled();
    const recognition = heard;
    later(1);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ question: 'what is the score' });
    expect(recognition.aborted).toBe(true);
    expect(recognition.onend).toBeNull();
    later(20000);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not submit twice when the browser ends after a final result', async () => {
    const fetch = mockFetch({ 'POST /ask': ok(answer) });
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    const { onend } = heard;
    await say('score');
    expect(onend).not.toBeNull();
    expect(heard.onend).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('retries once when a session ends within 2 seconds with nothing', () => {
    vi.useFakeTimers();
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    const first = heard;
    audio();
    later(500);
    act(() => first.onend());
    expect(heard).not.toBe(first);
    expect(first.aborted).toBe(true);
    expect(status()).toHaveTextContent('Starting mic');
    expect(screen.getByRole('button', { name: 'Stop listening' })).toBeEnabled();
    const second = heard;
    act(() => second.onerror({ error: 'no-speech' }));
    expect(heard).toBe(second);
    expect(status()).toHaveTextContent(NOTHING);
  });

  it('does not retry after a permission error, a late end or the stop button', () => {
    vi.useFakeTimers();
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    const denied = heard;
    act(() => denied.onerror({ error: 'not-allowed' }));
    expect(heard).toBe(denied);
    expect(status()).toHaveTextContent(/permission was denied/i);
    fireEvent.click(mic());
    const late = heard;
    later(2000);
    act(() => late.onend());
    expect(heard).toBe(late);
    expect(status()).toHaveTextContent(NOTHING);
    fireEvent.click(mic());
    const stopped = heard;
    fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }));
    expect(heard).toBe(stopped);
    expect(status()).toHaveTextContent(NOTHING);
  });

  it('shows event names, error codes and times only with ?voicedebug=1, never what was said', async () => {
    mockFetch({ 'POST /ask': ok(answer) });
    const { unmount } = render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    expect(screen.queryByTestId('voice-debug')).toBeNull();
    unmount();
    window.history.pushState({}, '', '/?voicedebug=1');
    try {
      render(<Ask matchId="demo" />);
      fireEvent.click(mic());
      audio();
      await say('secret words', false);
      act(() => heard.onerror({ error: 'network' }));
      const text = screen.getByTestId('voice-debug').textContent;
      expect(text).toMatch(/tap \+\d+ms.*start \+\d+ms.*audiostart \+\d+ms.*result \+\d+ms.*error network \+\d+ms/);
      expect(text).not.toMatch(/secret/);
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('makes no speechSynthesis calls on iOS', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
    mockFetch({ 'POST /ask': ok(answer) });
    render(<Ask matchId="demo" />);
    fireEvent.click(mic());
    await say('score');
    expect(screen.getByText(answer.answer)).toBeInTheDocument();
    fireEvent.click(mic());
    expect(synth.speak).not.toHaveBeenCalled();
    expect(synth.cancel).not.toHaveBeenCalled();
  });

  it('does not read an answer that arrives after the tab is left', async () => {
    let reply;
    mockFetch({ 'POST /ask': () => new Promise(resolve => { reply = resolve; }) });
    const { rerender } = render(<Ask matchId="demo" active />);
    fireEvent.click(mic());
    await say('score');
    rerender(<Ask matchId="demo" active={false} />);
    await act(async () => reply(ok(answer)));
    expect(screen.getByText(answer.answer)).toBeInTheDocument();
    expect(synth.speak).not.toHaveBeenCalled();
  });
});

describe('Leaderboard', () => {
  it('loads from REST then follows the WebSocket message and ignores older cycles', async () => {
    const bus = createBus();
    mockFetch({ 'GET /leaderboard': ok({ leaderboard: [{ name: 'Ben', points: 3 }] }) });
    render(<Leaderboard matchId="demo" bus={bus} resyncs={0} />);
    expect(await screen.findByRole('rowheader', { name: 'Ben' })).toBeInTheDocument();
    act(() => bus.emit({ type: 'leaderboard', cycle: 2, rows: [{ name: 'Asha', points: 13 }, { name: 'Ben', points: 3 }] }));
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Asha');
    act(() => bus.emit({ type: 'leaderboard', cycle: 1, rows: [] }));
    expect(screen.getByRole('rowheader', { name: 'Asha' })).toBeInTheDocument();
  });

  it('shows an error with retry, then the empty state', async () => {
    mockFetch({ 'GET /leaderboard': fail(500, { error: 'x' }) });
    render(<Leaderboard matchId="demo" bus={createBus()} resyncs={0} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load the leaderboard/i);
    vi.stubGlobal('fetch', vi.fn(async () => ok({ leaderboard: [] })));
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText(/no scores yet/i)).toBeInTheDocument();
  });
});

describe('Announcer', () => {
  const match = { batting_team_id: 'a', bowling_team_id: 'b', batting_team: 'Lions', bowling_team: 'Tigers' };
  const ball = extra => ({ type: 'ball', bowler: 'Zev', batter: 'Arin', batter_runs: 1, is_wicket: false, ...extra });

  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());
  const later = ms => vi.setSystemTime(Date.now() + ms);

  it('announces wickets, fours, sixes, over ends and results only, never history', () => {
    const bus = createBus();
    render(<Announcer bus={bus} match={match} />);
    const region = screen.getByTestId('announcer');
    expect(region).toHaveAttribute('aria-live', 'polite');
    act(() => bus.emit(ball({ batter_runs: 1 }), { live: true }));
    expect(spoken(region)).toBe('');
    act(() => bus.emit(ball({ batter_runs: 4 }), { live: false }));
    expect(spoken(region)).toBe('');
    act(() => bus.emit(ball({ batter_runs: 4 }), { live: true }));
    expect(spoken(region)).toBe('Four. Zev to Arin.');
    later(5000);
    act(() => bus.emit(ball({ is_wicket: true }), { live: true }));
    expect(spoken(region)).toMatch(/^Wicket\./);
    later(5000);
    act(() => bus.emit(ball({ batter_runs: 6 }), { live: true }));
    expect(spoken(region)).toMatch(/^Six\./);
    later(5000);
    act(() => bus.emit({ type: 'over_scored', over_no: 3, runs: 9 }, { live: true }));
    expect(spoken(region)).toBe('Over 3 complete. 9 runs.');
    later(5000);
    act(() => bus.emit({ type: 'match_end', winner: 'a', result: 'won by 5 runs' }, { live: true }));
    expect(spoken(region)).toBe('Match over: Lions won by 5 runs.');
  });

  it('keeps a last-ball wicket when the over end follows at once, then drops it later', () => {
    const bus = createBus();
    render(<Announcer bus={bus} match={match} />);
    const region = screen.getByTestId('announcer');
    act(() => bus.emit(ball({ is_wicket: true }), { live: true }));
    act(() => bus.emit({ type: 'over_scored', over_no: 3, runs: 9 }, { live: true }));
    expect(spoken(region)).toBe('Wicket. Zev to Arin. Over 3 complete. 9 runs.');
    later(5000);
    act(() => bus.emit(ball({ batter_runs: 4 }), { live: true }));
    expect(spoken(region)).toBe('Four. Zev to Arin.');
  });
});

describe('AuthPanel', () => {
  it('validates, shows plain server errors, then stores the login and closes', async () => {
    const post = vi.fn()
      .mockResolvedValueOnce(fail(409, { error: 'Email taken' }))
      .mockResolvedValueOnce({ ok: true, status: 201, json: async () => session });
    vi.stubGlobal('fetch', vi.fn(async () => post()));
    act(() => openPanel('signup'));
    render(<AuthPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText(/enter your name/i)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Asha' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@x.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Passw0rdOK' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already has an account/i);
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(getSnapshot().auth?.user.name).toBe('Asha'));
    expect(screen.queryByRole('heading', { name: 'Sign up' })).toBeNull();
  });
});
