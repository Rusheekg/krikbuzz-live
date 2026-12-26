import { useEffect, useState } from 'react';
import { fetchSummary } from './api.js';

// Loading, empty and error all render nothing on purpose: the summary is a bonus, and
// a failed or missing one must never disturb the match page. Refetches when the innings,
// cycle or status changes (the match itself remounts the screen).
export default function SummaryCard({ matchId, cycle, innings, status }) {
  const [summary, setSummary] = useState(null);
  useEffect(() => {
    const ctrl = new AbortController();
    fetchSummary(matchId, ctrl.signal).then(setSummary, () => {});
    return () => ctrl.abort();
  }, [matchId, cycle, innings, status]);
  if (!summary) return null;
  return (
    <section className="match-card summary-card" aria-labelledby="summary-heading">
      <h2 id="summary-heading" className="panel-title">
        Innings {summary.innings} summary
        {summary.source === 'llm' && (
          <>
            <span className="ai-label" aria-hidden="true">AI</span>
            <span className="sr-only">(written by AI)</span>
          </>
        )}
      </h2>
      <p>{summary.summary}</p>
      {summary.highlights.length > 0 && (
        <ul className="summary-list" aria-label="Highlights">
          {summary.highlights.map(h => <li key={h}>{h}</li>)}
        </ul>
      )}
    </section>
  );
}
