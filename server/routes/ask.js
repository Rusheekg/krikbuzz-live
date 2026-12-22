import { knownMatch, limit } from '../http.js';
import { ask, validate } from '../schemas.js';

export function askRoutes(router) {
  router.post('/:id/ask', limit(), validate(ask), knownMatch, (_req, res) => {
    res.json({ answer: "I can't answer that from the match data.", grounded: false });
  });
}
