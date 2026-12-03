export type Verdict = { member: string; scheduleId: string; bodyHash: string; vote: "yes" | "no" };

export function tally(members: string[], verdicts: Verdict[], scheduleId: string, bodyHash: string): { yes: number; no: number; outcome: "approved" | "rejected" | "pending" } {
  const committee = new Set(members);
  const seen = new Set<string>();
  let yes = 0;
  let no = 0;
  for (const verdict of verdicts) {
    if (verdict.scheduleId !== scheduleId || verdict.bodyHash !== bodyHash || !committee.has(verdict.member) || seen.has(verdict.member)) continue;
    seen.add(verdict.member);
    if (verdict.vote === "yes") yes += 1;
    else no += 1;
  }
  const threshold = Math.floor(committee.size / 2) + 1;
  const rejection = committee.size - threshold + 1;
  return { yes, no, outcome: yes >= threshold ? "approved" : no >= rejection ? "rejected" : "pending" };
}
