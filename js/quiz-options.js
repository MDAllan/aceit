const SPECIAL_OPTION = /\b(?:all|none)\s+of\s+(?:the\s+)?(?:above|these)\b/i;
// "Both A and B", "C only". Inside a sentence the letters must be capitals, so "spinal cord" (c-or-d), "core" and "only a few" don't count.
const LETTERS_IN_TEXT = /\b[A-F](?:(?:\s+(?:and|or)\s+|\s*[&,]\s*)[A-F])+\b|\b(?:[A-F]\s+only|[Oo]nly\s+[A-F])\b/;
const LETTERS_ALONE = /^\s*(?:(?:both\s+)?[a-f](?:(?:\s+(?:and|or)\s+|\s*[&,]\s*)[a-f])+(?:\s+only)?|[a-f]\s+only|only\s+[a-f])\s*\.?\s*$/i;

export const refersToLetters = (text) => LETTERS_IN_TEXT.test(text) || LETTERS_ALONE.test(text);

export function prepareOptions(question, random = Math.random) {
  const options = (question.options || []).map((text, index) => ({ id: `${question.id || "question"}:${index}`, text, index }));
  if (options.some((option) => refersToLetters(option.text))) {
    return { options, answerIndex: options.findIndex((option) => option.index === question.answer) };
  }

  const special = options.filter((option) => SPECIAL_OPTION.test(option.text));
  const regular = options.filter((option) => !SPECIAL_OPTION.test(option.text));
  for (let i = regular.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [regular[i], regular[j]] = [regular[j], regular[i]];
  }
  const presented = [...regular, ...special];
  return { options: presented, answerIndex: presented.findIndex((option) => option.index === question.answer) };
}
