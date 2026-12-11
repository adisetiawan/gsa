# 0007 — Progress levels and skills

- Status: Accepted
- Date: 2026-12-11

## Decision

- **Staff define the reference data:**
  - ordered **Levels**
  - **Skill categories**
  - **Skills**, each belonging to a category and optionally tied to a Level
- **Each Member has a current Level.** Coaches and staff set it, and every change is stored with its date and who made it.
- **Member skills:** each Member has one status per skill: `not_started` | `learning` | `achieved`.
  - Coaches and staff change statuses; holders can only read them.
  - Every change is appended to `member_skill_history` (status, date, who, optional note).
- **Holder progress view:**
  - the current Level
  - the skills for that Level, grouped by category, with their statuses
  - a timeline of achievements
