import { z } from 'zod';

const text = z.string().trim().min(1).refine(value => !value.includes('\0'));
const email = z.string().trim().toLowerCase().email();
const password = z.string().min(8).regex(/\p{L}/u).regex(/[0-9]/);
export const login = z.strictObject({ email, password });
export const signup = login.extend({ name: text, role: z.unknown().optional() });
export const prediction = z.strictObject({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.int().min(1).max(20),
  bucket: z.enum(['0-5', '6-10', '11+']),
});
export const chat = z.strictObject({ text });
export const ask = z.strictObject({ question: text });
const integer = z.string().regex(/^\d+$/).transform(Number).pipe(z.int());
export const subscription = z.strictObject({ matchId: text, since: integer });
export const balls = z.strictObject({
  since: integer.default(0),
  limit: integer.pipe(z.number().min(1).max(500)).default(500),
});

const empty = z.strictObject({});
const match = z.strictObject({ id: text });

export function validate(body = empty, query = empty) {
  return (req, res, next) => {
    const input = body.safeParse(req.body);
    const params = query.safeParse(req.query);
    const route = req.params.id ? match : empty;
    if (!input.success || !params.success || !route.safeParse(req.params).success) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    req.body = input.data;
    req.query = params.data;
    next();
  };
}
