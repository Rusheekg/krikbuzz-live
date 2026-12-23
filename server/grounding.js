import { generate } from './ai.js';

const instruction = 'Rephrase this cricket fact in one short, natural English sentence. ' +
  'Keep all full names and exact digits including decimals and scores, in order. ' +
  'Use digits, never spell out numbers. No new facts, explanation, quotes or formatting.';

const common = 'a an the is are has have now at on in of by for to from with and it that this currently';
const numbers = /\d+(?:[./]\d+)*/g;

// Check complete names, then allow only known cricket vocabulary. Checking
// capitalized words alone would miss an invented lowercase name or number word.
export function grounded(line, fact, names, vocabulary) {
  if (!line || /[^a-zA-Z0-9 ,.!/]/.test(line)) return false;
  // Keep the order of participants so a swap cannot credit the bowler with the shot.
  const ordered = [...names].sort((a, b) => fact.indexOf(a) - fact.indexOf(b));
  let previous = -1;
  for (const name of ordered) {
    const index = line.indexOf(name);
    if (index <= previous || /[a-zA-Z0-9]/.test(line.charAt(index - 1) + line.charAt(index + name.length))) return false;
    previous = index;
    line = line.replace(name, ' ');
    fact = fact.replace(name, ' ');
  }
  if (/[a-z]\d|\d[a-z]|(?:^|\s)[.,]\d|\d,\d/i.test(line) || line.replace(numbers, '').includes('/')) return false;
  if ((line.match(numbers) ?? []).join() !== (fact.match(numbers) ?? []).join()) return false;
  const allowed = new Set((fact + ' ' + common + ' ' + vocabulary).toLowerCase().match(/[a-z]+/g));
  for (const token of line.matchAll(/[a-z]+/gi)) {
    const word = token[0].toLowerCase();
    if (!allowed.has(word) || (token.index > 0 && token[0] !== word)) return false;
  }
  return true;
}

export async function rephrase(kind, fact, names, vocabulary, llm = generate, options) {
  const prompt = kind === 'commentary'
    ? instruction + ' Keep the outcome explicit. Use only the words in the fact, simple connecting words and these alternatives: ' +
      vocabulary + '. Use only commas, periods and exclamation marks for punctuation.'
    : instruction;
  const line = await llm(kind, prompt, fact, options);
  if (!line || grounded(line.text, fact, names, vocabulary)) return line;
  options?.onMiss?.(line.model, 'validation');
  return null;
}
