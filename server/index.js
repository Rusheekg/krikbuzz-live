import { createApp } from './app.js';
import { recoverCommentary } from './commentary.js';
import { attachHub } from './hub.js';
import { startSimulator } from './sim.js';

const port = Number(process.env.PORT) || 3000;
recoverCommentary().catch(() => console.error('Commentary recovery failed'));
const server = createApp().listen(port, () => {
  startSimulator('demo');
  console.log(`Krikbuzz Live listening on port ${port}`);
});
attachHub(server);
