import { handle, knownMatch } from '../http.js';
import { validate } from '../schemas.js';
import { inningsSummary } from '../summary.js';

export function summaryRoutes(router) {
  router.get('/:id/summary', validate(), knownMatch, handle(async (req, res) => {
    res.json({ summary: await inningsSummary(req.params.id) });
  }));
}
