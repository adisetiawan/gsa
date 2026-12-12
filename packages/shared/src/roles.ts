export const ROLES = ['owner', 'staff', 'coach', 'holder'] as const
export type Role = (typeof ROLES)[number]

/** Roles that make an operation an admin operation, exposed over MCP (ADR 0009). */
export const ADMIN_ROLES: readonly Role[] = ['owner', 'staff']

export const isAdmin = (roles: readonly Role[]) => roles.some((r) => ADMIN_ROLES.includes(r))
