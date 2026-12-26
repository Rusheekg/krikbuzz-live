import { createApp } from './app.js';
import { recoverCommentary } from './commentary.js';
import { attachHub } from './hub.js';
import { startSimulator } from './sim.js';

const port = Number(process.env.PORT ?? (process.env.NODE_ENV === 'production' ? undefined : 3000));
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Set a valid PORT');
const app = createApp();
recoverCommentary().catch(() => console.error('Commentary recovery failed'));
const server = app.listen(port, () => {
  // One instance owns the simulator when several share a database. Default on.
  if (!['0', 'false', 'off'].includes(process.env.RUN_SIMULATOR?.toLowerCase())) startSimulator('demo');
  console.log(`Krikbuzz Live listening on port ${port}`);
});
attachHub(server);
