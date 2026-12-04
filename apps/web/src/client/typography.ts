/**
 * No hanging short words: an article, preposition, conjunction or subject/possessive pronoun stays on the line of the
 * word after it, a number stays with its unit, a word stays with the dash after it, and "2-of-3" never splits at its
 * hyphens. Glued runs are capped so a heading still fits a phone card; past the cap a weak word (conjunction, pronoun)
 * may end a line, an article or preposition never does. Pure and idempotent: a second pass returns the same string.
 */
const NBSP = " ";
const STRONG = new Set(["a", "an", "the", "of", "to", "in", "on", "at", "by", "for", "from", "with", "into", "onto", "per", "via", "over", "under", "about", "after", "before", "no", "not"]);
const WEAK = new Set(["and", "or", "but", "nor", "so", "as", "if", "than", "i", "we", "you", "he", "she", "it", "they", "my", "your", "our", "its", "his", "her", "their", "is", "be"]);
const MAX_RUN = 18;

const lastWord = (token: string): string => (token.split(NBSP).pop() ?? "").replace(/^[("'“‘]+/, "").toLowerCase();
const isDash = (token: string): boolean => /^[-–—]( |$)/.test(token);
const isNumber = (token: string): boolean => /^[($]?\d[\d.,]*%?$/.test(lastWordRaw(token));
const lastWordRaw = (token: string): string => token.split(NBSP).pop() ?? "";
const firstLength = (token: string): number => (token.split(NBSP)[0] ?? "").length;

export function glue(text: string): string {
  const fixed = text.replace(/(\d)-of-(\d)/g, "$1‑of‑$2");
  if (!fixed.includes(" ")) return fixed;
  const tokens = fixed.split(" ");
  let out = tokens[0]!;
  let run = tokens[0]!.length;
  for (let index = 1; index < tokens.length; index += 1) {
    const previous = tokens[index - 1]!; const next = tokens[index]!;
    const word = lastWord(previous);
    const wanted = previous !== "" && next !== "" && (STRONG.has(word) || WEAK.has(word) || isDash(next) || (isNumber(previous) && /^[A-Za-z%]/.test(next)));
    const fits = run + 1 + firstLength(next) <= MAX_RUN;
    if (wanted && (fits || STRONG.has(word) || isDash(next))) { out += NBSP + next; run += 1 + next.length; }
    else { out += " " + next; run = next.length; }
  }
  return out;
}

const SKIP = new Set(["TEXTAREA", "INPUT", "CODE", "PRE", "SCRIPT", "STYLE"]);

/** Glues every text node under root now and whenever the page adds or changes text later. */
export function keepGlued(root: Node): MutationObserver {
  const fix = (node: Node): void => {
    if (node.nodeType === 3) {
      if (node.parentElement !== null && SKIP.has(node.parentElement.tagName)) return;
      const next = glue(node.nodeValue ?? "");
      if (next !== node.nodeValue) node.nodeValue = next;
      return;
    }
    if (node.nodeType === 1 && SKIP.has((node as Element).tagName)) return;
    node.childNodes.forEach(fix);
  };
  fix(root);
  const observer = new MutationObserver((records) => { for (const record of records) { if (record.type === "characterData") fix(record.target); else record.addedNodes.forEach(fix); } });
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  return observer;
}
