/** MEM-2. */
export const MEMBER_STATUSES = ['pending', 'active', 'inactive'] as const
export type MemberStatus = (typeof MEMBER_STATUSES)[number]

export const GENDERS = ['female', 'male'] as const
export type Gender = (typeof GENDERS)[number]

/** `GSA-0001`: the Member ID shown to people. Never the phone number (glossary). */
export const MEMBER_NO_PREFIX = 'GSA'
export const formatMemberNo = (seq: number) => `${MEMBER_NO_PREFIX}-${String(seq).padStart(4, '0')}`

/** PRG-2: a Member's status on one Skill. No row means `not_started`. */
export const SKILL_STATUSES = ['not_started', 'learning', 'achieved'] as const
export type SkillStatus = (typeof SKILL_STATUSES)[number]
