/**
 * V1 is a personal, single-user build (ADR-007). The local user is seeded by
 * migration 0001; every repository still takes an explicit userId so real auth can
 * replace this without touching data access.
 */
export const LOCAL_USER_ID = '00000000-0000-4000-8000-000000000001'
