/**
 * No hanging short words: an article, preposition, conjunction or pronoun stays on the line of the word after it,
 * a number stays with its unit, a word stays with the dash after it, and "2-of-3" never splits at its hyphens.
 * A glued run longer than MAX_RUN is split so a heading still fits a phone card: first after a pronoun, then after a
 * conjunction, an article or preposition only as a last resort, a number or a dash never. Pure and idempotent: the input
 * is normalized first, so a second pass rebuilds the same runs.
 */
const NBSP = "\u00A0";
const PRONOUN = new Set(["i", "we", "you", "he", "she", "it", "they", "me", "us", "him", "them", "my", "your", "our", "its", "his", "her", "their"]);
const CONJ = new Set(["and", "or", "but", "nor", "so", "as", "if", "than", "is", "be"]);
const STRONG = new Set(["a", "an", "the", "of", "to", "in", "on", "at", "by", "for", "from", "with", "into", "onto", "per", "via", "over", "under", "about", "after", "before", "no", "not"]);
const MAX_RUN = 18;

const bare = (word: string): string => word.replace(/^[("'“‘]+/, "").toLowerCase();
const isNumber = (word: string): boolean => /^[($]?\d[\d.,]*%?$/.test(word);
const isDash = (word: string): boolean => /^[-–—]$/.test(word);

/** 0 = no glue; otherwise how bad a break here is when a run must be split: 1 pronoun, 2 conjunction, 3 article or preposition, 9 never. */
function bond(left: string, right: string): number {
  if (left === "" || right === "") return 0;
  if (isDash(right) || (isNumber(left) && /^[A-Za-z%]/.test(right))) return 9;
  const word = bare(left);
  return STRONG.has(word) ? 3 : CONJ.has(word) ? 2 : PRONOUN.has(word) ? 1 : 0;
}

export function glue(text: string): string {
  const words = text.replace(/\u00A0/g, " ").replace(/(\d)-of-(\d)/g, "$1\u2011of\u2011$2").split(" ");
  const joined = words.slice(1).map((word, index) => bond(words[index]!, word) > 0);
  const length = (from: number, to: number): number => words.slice(from, to + 1).join(" ").length;
  const split = (from: number, to: number): void => {
    if (length(from, to) <= MAX_RUN) return;
    let best = -1; let bestCost = Infinity;
    for (let gap = from; gap < to; gap += 1) {
      const cost = bond(words[gap]!, words[gap + 1]!) * 1_000 + Math.max(length(from, gap), length(gap + 1, to));
      if (joined[gap] && cost < bestCost) { best = gap; bestCost = cost; }
    }
    if (best < 0 || bond(words[best]!, words[best + 1]!) === 9) return;
    joined[best] = false; split(from, best); split(best + 1, to);
  };
  let start = 0;
  for (let index = 0; index <= joined.length; index += 1) if (index === joined.length || !joined[index]) { split(start, index); start = index + 1; }
  return words.reduce((out, word, index) => index === 0 ? word : out + (joined[index - 1] ? NBSP : " ") + word, "");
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
