import { answerQuestion } from '../ask.js';
import { handle, knownMatch, limit } from '../http.js';
import { ask, validate } from '../schemas.js';

export function askRoutes(router) {
  router.post('/:id/ask', limit(), validate(ask), knownMatch, handle(async (req, res) => {
    res.json(await answerQuestion(req.params.id, req.body.question));
  }));
}
