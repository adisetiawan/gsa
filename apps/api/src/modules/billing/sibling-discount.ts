import { percentOf } from '@gsa/shared'

/** A period line, as far as the sibling discount cares. */
export type PeriodLine = { memberId: string; memberName: string; isKid: boolean; amount: number }
export type SiblingDiscount = {
  memberId: string
  memberName: string
  subtotal: number
  amount: number
}

/**
 * BIL-5, per invoice: the kid Members with period lines, ranked by their
 * period subtotal (highest first; equal ones by name, then id). The first pays
 * in full; each further kid gets `-pct%` of their subtotal as a discount line.
 * Adults are never discounted, and neither are other kinds of line (callers
 * pass period lines only).
 */
export function siblingDiscounts(lines: PeriodLine[], pct: number): SiblingDiscount[] {
  const kids = new Map<string, { memberId: string; memberName: string; subtotal: number }>()
  for (const l of lines) {
    if (!l.isKid) continue
    const kid = kids.get(l.memberId) ?? {
      memberId: l.memberId,
      memberName: l.memberName,
      subtotal: 0,
    }
    kid.subtotal += l.amount
    kids.set(l.memberId, kid)
  }
  const ranked = [...kids.values()].sort(
    (a, b) =>
      b.subtotal - a.subtotal ||
      a.memberName.localeCompare(b.memberName) ||
      a.memberId.localeCompare(b.memberId),
  )
  return ranked
    .slice(1)
    .map((k) => ({ ...k, amount: -percentOf(k.subtotal, pct) }))
    .filter((d) => d.amount !== 0)
}
