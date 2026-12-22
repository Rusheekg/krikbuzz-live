import { useEffect, useReducer, useRef, useState } from 'react';
import { fetchBalls, fetchMatches, socketUrl } from './api.js';
import { emptyFeed, feedReducer, initialSince, PAGE_SIZE } from './feed.js';

const backoff = attempt => Math.min(1000 * 2 ** attempt, 10000);
// Balls that arrive this soon after a connect are replay, not news. They are not announced.
export const REPLAY_WINDOW_MS = 1500;

// Keeps one match's feed in sync. `match` is the row from GET /api/matches and is
// only used to start; after that the last received seq drives every reconnect.
// `onMessage(message, { live })` sees every WebSocket message. `resyncs` counts
// reconnects, so panels can reload their REST data after a gap.
export function useMatchStream(match, onMessage) {
  const [feed, dispatch] = useReducer(feedReducer, emptyFeed);
  const [status, setStatus] = useState('connecting'); // connecting | live | reconnecting
  const [resyncs, setResyncs] = useState(0);
  const retryNow = useRef(() => {});
  const handler = useRef(onMessage);
  const feedRef = useRef(feed);
  useEffect(() => { handler.current = onMessage; feedRef.current = feed; });
  const matchId = match.id;

  useEffect(() => {
    let closed = false;
    let socket = null;
    let timer = null;
    let attempt = 0;
    let paging = false;
    let opened = 0;
    let liveAfter = 0;
    let seq = initialSince(match.latest_seq);
    dispatch({ type: 'init', match });
    setStatus('connecting');
    setResyncs(0);

    function schedule() {
      if (closed) return;
      setStatus('reconnecting');
      clearTimeout(timer);
      timer = setTimeout(connect, backoff(attempt++));
    }

    // Replayed balls carry no commentary, so read the recent window over REST and
    // merge it by seq. Rows we already hold only gain their commentary.
    async function resyncBalls() {
      try {
        const held = feedRef.current.balls;
        const since = held.length ? Math.max(0, held[0].seq - 1) : seq;
        const page = await fetchBalls(matchId, since, PAGE_SIZE);
        if (!closed && page.balls.length) dispatch({ type: 'rows', rows: page.balls });
      } catch { /* the socket replay still delivers the balls */ }
    }

    async function pageThrough() {
      paging = true;
      try {
        for (;;) {
          const page = await fetchBalls(matchId, seq, PAGE_SIZE);
          if (closed) return;
          if (page.balls.length) dispatch({ type: 'rows', rows: page.balls });
          seq = Math.max(seq, page.next_since);
          if (page.balls.length < PAGE_SIZE) break;
        }
        const current = (await fetchMatches()).find(m => m.id === matchId);
        if (closed) return;
        if (current) dispatch({ type: 'refresh', match: current });
        paging = false;
        connect();
      } catch {
        paging = false;
        schedule(); // reconnecting resumes from the last seq we hold
      }
    }

    function connect() {
      if (closed) return;
      clearTimeout(timer);
      socket = new WebSocket(socketUrl(matchId, seq));
      socket.onopen = () => {
        const afterGap = attempt > 0; // an earlier connect failed, so panels may have missed data
        attempt = 0;
        opened++;
        liveAfter = Date.now() + REPLAY_WINDOW_MS;
        setStatus('live');
        if (opened > 1 || afterGap) setResyncs(n => n + 1);
        resyncBalls();
      };
      socket.onmessage = event => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === 'ball') {
          seq = Math.max(seq, message.seq);
          dispatch({ type: 'ball', message });
        } else if (message.type === 'commentary') {
          dispatch({ type: 'commentary', message });
        } else if (message.type === 'match_end') {
          dispatch({ type: 'match_end', message });
        } else if (message.type === 'replay_truncated') {
          // Server closes after this; page via REST from where it stopped, then reconnect.
          seq = Math.max(seq, message.next_since);
          socket.onclose = null;
          socket.close();
          pageThrough();
          return;
        }
        handler.current?.(message, { live: Date.now() >= liveAfter });
      };
      socket.onclose = () => {
        if (!closed && !paging) schedule();
      };
    }

    retryNow.current = () => {
      if (closed || paging) return;
      attempt = 0;
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
      connect();
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [matchId]); // match is only the starting snapshot

  return { feed, status, resyncs, retry: () => retryNow.current() };
}
