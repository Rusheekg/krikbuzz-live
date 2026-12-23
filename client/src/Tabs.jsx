import { useRef } from 'react';

export const tabId = (prefix, id) => `${prefix}-tab-${id}`;
export const panelId = (prefix, id) => `${prefix}-panel-${id}`;

// WAI-ARIA tabs with a roving tab stop. Arrow keys move and select, Home and End jump
// to the ends. Panels are rendered by the caller and stay mounted while hidden.
export default function Tabs({ tabs, active, onChange, label, prefix }) {
  const buttons = useRef({});

  function onKeyDown(event) {
    const at = tabs.findIndex(t => t.id === active);
    const last = tabs.length - 1;
    const next = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onChange(tabs[next].id);
    buttons.current[tabs[next].id]?.focus();
  }

  return (
    <div role="tablist" aria-label={label} className="tabs" onKeyDown={onKeyDown}>
      {tabs.map(t => (
        <button
          key={t.id} ref={el => { buttons.current[t.id] = el; }} type="button" role="tab"
          id={tabId(prefix, t.id)} aria-controls={panelId(prefix, t.id)} aria-selected={t.id === active}
          tabIndex={t.id === active ? 0 : -1} className="tab" onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
