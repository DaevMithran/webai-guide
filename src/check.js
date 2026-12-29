// Checks a final answer against the facts the tools returned in this question. An answer that
// fails any check is not shown; the app falls back to a plain answer built from the same facts.
//
// facts:   {id: {id, text, names?: [nameId], verdict?: bandId}}
// names:   [{id, words:[...]}] every name the app cares about (planets, for example), in all languages
// bands:   [{id, words:[...]}] verdict words, longest first not required
// scripts: {languageCode: RegExp} a character the answer must contain in that language

const DIGITS = {'०':'0','१':'1','२':'2','३':'3','४':'4','५':'5','६':'6','७':'7','८':'8','९':'9',
  '௦':'0','௧':'1','௨':'2','௩':'3','௪':'4','௫':'5','௬':'6','௭':'7','௮':'8','௯':'9'};
const asciiDigits = text => text.replace(/[०-९௦-௯]/g, d => DIGITS[d]);
const numbersIn = text => new Set((asciiDigits(text).match(/\d+/g) ?? []).map(n => String(Number(n))));
const latin = /^[\x00-\x7F’‘“”–—…]+$/;

// A word matches on its own in Latin script; Tamil and Hindi words match where they appear,
// since case endings attach to them (சனியின், शनि की).
function mentions(text, word) {
  if (latin.test(word)) return new RegExp(`(^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'iu').test(text);
  return text.includes(word);
}
// Removes matched words so that "leans supportive" isn't also read as "supportive".
// Also used by apps to tag a fact with the names its text mentions.
export function namesIn(text, entries) { return [...found(text, entries)]; }
function found(text, entries) {
  const words = entries.flatMap(entry => entry.words.map(word => ({id:entry.id, word})))
    .sort((a, b) => b.word.length - a.word.length);
  const ids = new Set();
  let rest = text;
  for (const {id, word} of words) {
    if (!mentions(rest, word)) continue;
    ids.add(id);
    rest = rest.split(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')).join(' ');
  }
  return ids;
}

export function checkAnswer({answer, sources, facts, language, names = [], bands = [], scripts = {},
  maxWords = 120, allowedNumbers = []}) {
  if (typeof answer !== 'string' || !answer.trim()) return {ok:false, reason:'empty'};
  if (!Array.isArray(sources) || !sources.length) return {ok:false, reason:'no-sources'};
  const cited = sources.map(id => facts[id]);
  if (cited.some(fact => !fact)) return {ok:false, reason:'unknown-source'};
  if ((answer.match(/\S+/gu)?.length ?? 0) > maxWords) return {ok:false, reason:'too-long'};
  if (scripts[language] && !scripts[language].test(answer)) return {ok:false, reason:'language'};

  const citedText = cited.map(fact => fact.text).join(' ');
  const known = new Set([...numbersIn(citedText), ...allowedNumbers.map(n => String(Number(n)))]);
  if ([...numbersIn(answer)].some(n => !known.has(n))) return {ok:false, reason:'new-number'};

  const citedNames = new Set(cited.flatMap(fact => fact.names ?? []));
  if ([...found(answer, names)].some(id => !citedNames.has(id))) return {ok:false, reason:'new-name'};

  const verdicts = new Set(cited.map(fact => fact.verdict).filter(Boolean));
  if (verdicts.size && [...found(answer, bands)].some(id => !verdicts.has(id))) return {ok:false, reason:'verdict'};
  return {ok:true};
}

// Checks a tour: every part as an answer of its own (shorter), the sections known and not repeated,
// and, when the app says which section a fact belongs to, each part citing a fact of its section,
// so the words match what the page shows while they are read.
//
// sections:  the section IDs this tour may use
// sectionOf: optional (fact) => section ID or undefined
export function checkTour({parts, facts, sections, sectionOf, minParts = 2, maxParts = 7, maxWordsPerPart = 60, ...options}) {
  if (!Array.isArray(parts) || parts.length < minParts) return {ok:false, reason:'too-few-parts'};
  if (parts.length > maxParts) return {ok:false, reason:'too-many-parts'};
  const seen = new Set();
  for (const [index, part] of parts.entries()) {
    if (!sections.includes(part.section)) return {ok:false, reason:'unknown-section', part:index};
    if (seen.has(part.section)) return {ok:false, reason:'repeated-section', part:index};
    seen.add(part.section);
    const checked = checkAnswer({...options, answer:part.text, sources:part.sources, facts, maxWords:maxWordsPerPart});
    if (!checked.ok) return {...checked, part:index};
    if (sectionOf && !part.sources.some(id => sectionOf(facts[id]) === part.section)) return {ok:false, reason:'wrong-section', part:index};
  }
  return {ok:true};
}
