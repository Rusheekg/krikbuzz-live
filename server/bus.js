import Redis from 'ioredis';

const CHANNEL = 'krikbuzz:events';

// Fan-out over Redis pub/sub. pub and sub need only ioredis's small surface
// (publish, subscribe, on, quit), so tests pass fakes. Never log the URL: it holds credentials.
export function createBus(pub, sub, log = console) {
  let onMessage = () => {};
  let onReconnect = () => {};
  let down = false;
  const lost = error => {
    if (!down) log.error('Redis unavailable, live events stay local until it returns:', error?.code ?? error?.message);
    down = true;
  };
  for (const client of [pub, sub]) {
    client.on('error', lost);
    client.on('close', () => lost());
  }
  sub.on('ready', () => {
    sub.subscribe(CHANNEL).catch(lost);
    // Events published while we were away are gone: make clients resume from the database.
    if (down) {
      down = false;
      log.error('Redis reconnected');
      onReconnect();
    }
  });
  sub.on('message', (_channel, raw) => {
    try {
      onMessage(JSON.parse(raw));
    } catch {
      log.error('Ignoring malformed Redis event');
    }
  });
  return {
    publish: event => pub.publish(CHANNEL, JSON.stringify(event)),
    onMessage: fn => { onMessage = fn; },
    onReconnect: fn => { onReconnect = fn; },
    close: () => { pub.disconnect(); sub.disconnect(); },
  };
}

export function redisBus(url) {
  const options = { maxRetriesPerRequest: 1, enableOfflineQueue: false };
  // The subscriber must queue its SUBSCRIBE until the first connect.
  return createBus(new Redis(url, options), new Redis(url, { ...options, enableOfflineQueue: true }));
}
