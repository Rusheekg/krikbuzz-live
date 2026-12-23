import { createApp } from './app.js';
import { recoverCommentary } from './commentary.js';
import { attachHub } from './hub.js';
import { startSimulator } from './sim.js';

const port = Number(process.env.PORT ?? (process.env.NODE_ENV === 'production' ? undefined : 3000));
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Set a valid PORT');
const app = createApp();
recoverCommentary().catch(() => console.error('Commentary recovery failed'));
const server = app.listen(port, () => {
  startSimulator('demo');
  console.log(`Krikbuzz Live listening on port ${port}`);
});
attachHub(server);
