import { createApp } from './app.js';
import { attachHub } from './hub.js';
import { startSimulator } from './sim.js';

const port = Number(process.env.PORT) || 3000;
const server = createApp().listen(port, () => {
  startSimulator('demo');
  console.log(`Krikbuzz Live listening on port ${port}`);
});
attachHub(server);
