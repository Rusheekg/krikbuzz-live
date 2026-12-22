import { useEffect, useRef } from 'react';

// Tiny publish/subscribe so one WebSocket feeds every panel on the match screen.
export function createBus() {
  const listeners = new Set();
  return {
    emit(message, info) { listeners.forEach(fn => fn(message, info)); },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

export function useBus(bus, handler) {
  const latest = useRef(handler);
  useEffect(() => { latest.current = handler; });
  useEffect(() => bus.on((message, info) => latest.current(message, info)), [bus]);
}
