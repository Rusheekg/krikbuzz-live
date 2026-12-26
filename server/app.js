import express from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import { configureProxy, origins } from './network.js';
import { authRoutes, checkSecret } from './auth.js';
import { validate } from './schemas.js';
import { matchRoutes } from './routes/matches.js';
import { predictionRoutes } from './routes/predictions.js';
import { chatRoutes } from './routes/chat.js';
import { askRoutes } from './routes/ask.js';
import { summaryRoutes } from './routes/summary.js';
import { pushRoutes } from './push.js';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/dist');

export function createApp({ isAbusive } = {}) {
  checkSecret();
  const app = express();
  configureProxy(app);
  app.disable('x-powered-by');
  app.set('query parser', 'simple');
  app.use(helmet());
  app.use(compression());
  app.use(cors({ origin: origins() }));
  app.use(express.json({ limit: '10kb' }));

  app.get('/api/health', validate(), (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  authRoutes(app);
  pushRoutes(app);
  const matches = express.Router();
  matchRoutes(matches);
  predictionRoutes(matches);
  chatRoutes(matches, isAbusive);
  askRoutes(matches);
  summaryRoutes(matches);
  app.use('/api/matches', matches);

  // Unknown API paths stay JSON 404s; everything else is the single-page app.
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
  if (existsSync(dist)) {
    // Hashed assets never change; everything else must be revalidated so a deploy shows at once.
    app.use(express.static(dist, {
      setHeaders: (res, file) => res.setHeader('Cache-Control', file.includes(path.sep + 'assets' + path.sep)
        ? 'public, max-age=31536000, immutable' : 'no-cache'),
    }));
    app.get(/^\/(?!ws(?:\/|$))/, (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(dist, 'index.html')));
  }

  app.use((err, _req, res, _next) => {
    if (err.status === 404) return res.status(404).json({ error: 'Unknown match' });
    if (err.status === 413) return res.status(413).json({ error: 'Body too large' });
    if (err.status === 400) return res.status(400).json({ error: 'Invalid request' });
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
