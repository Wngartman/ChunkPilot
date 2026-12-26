import type { HelpArticle } from './articles';

const normalize = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
const common = new Set('a an the i on to it at and of for is my this that why are when how do does me between in with after get getting having not can server minecraft java'.split(' '));
const index = new WeakMap<HelpArticle, { title: string; terms: string; signatures: string[]; body: string }>();

function indexed(article: HelpArticle) {
  let fields = index.get(article);
  if (!fields) {
    fields = { title: normalize(article.title), terms: normalize(article.aliases.join(' ')),
      signatures: article.exactSignatures.map(normalize), body: normalize([article.plainLanguage, ...article.safeSteps].join(' ')) };
    index.set(article, fields);
  }
  return fields;
}

export function searchHelpArticles(articles: HelpArticle[], query: string): HelpArticle[] {
  const phrase = normalize(query.slice(0, 4096));
  if (!phrase) return articles;
  const words = [...new Set(phrase.split(' ').filter(term => term.length > 1 && !common.has(term)))].slice(0, 32);
  const terms = words.length ? words : [phrase];
  return articles.map(article => {
    const fields = indexed(article);
    // Short JVM messages are often copied without the exception class or with a path prefix.
    const signature = fields.signatures.reduce((best, value) => {
      if (value.length > 4 && phrase.includes(value))
        return Math.max(best, article.code === 'network-bind-unspecified' ? 1 : value.length);
      const detail = value.replace(/^outofmemoryerror /, '');
      return detail !== value && detail.length >= 10 && phrase.includes(detail) ? Math.max(best, detail.length) : best;
    }, 0);
    const matches = terms.map(term => fields.title.includes(term) ? 6 : fields.terms.includes(term) ? 5
      : fields.signatures.some(value => value.includes(term)) ? 4 : fields.body.includes(term) ? 1 : 0);
    const score = signature * 100 + (fields.terms.includes(phrase) ? 30 : 0) +
      matches.reduce<number>((sum, weight) => sum + weight, 0);
    return { article, score, include: signature > 0 || matches.filter(Boolean).length >= Math.ceil(terms.length * .7) };
  }).filter(result => result.include).sort((a, b) => b.score - a.score).map(result => result.article);
}
