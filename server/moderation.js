const blocked = new Set([
  'ass', 'asshole', 'bastard', 'bitch', 'bullshit', 'cunt', 'dick', 'dickhead',
  'fuck', 'fucker', 'fucking', 'idiot', 'moron', 'motherfucker', 'shit', 'stupid',
  'bc', 'mc', 'bhenchod', 'behenchod', 'benchod', 'bahenchod', 'bhosdi', 'bhosdike', 'bsdk',
  'chutiya', 'chutiye', 'chutia', 'chutiyaa', 'gandu', 'gaandu', 'harami', 'haraami',
  'kamina', 'kamine', 'kameena', 'kameene', 'lund', 'madarchod', 'madharchod', 'maderchod',
  'haramzada', 'haramzade', 'saala', 'saale', 'behen chod', 'bhen chod', 'madar chod',
  'बहनचोद', 'भेनचोद', 'भोसड़ीके', 'चूतिया', 'चुतिया', 'चूतिये', 'गांडू',
  'हरामी', 'कमीना', 'कमीने', 'लंड', 'मादरचोद', 'बहन चोद', 'मादर चोद', 'भोसड़ी के',
]);

export async function isAbusive(text) {
  // Keep combining marks with their letters, including Devanagari vowel signs.
  const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [];
  return words.some((word, i) => blocked.has(word) ||
    (i > 0 && blocked.has(words[i - 1] + ' ' + word)));
}
