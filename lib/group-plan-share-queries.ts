import { randomBytes } from 'node:crypto';

import db from '@/lib/db';
import type { GroupPlanShareSnapshot } from '@/lib/group-plan-share';

export type ActiveGroupPlanShare = {
  id: string;
  token: string;
  createdAt: Date;
  expiresAt: Date;
  snapshot: GroupPlanShareSnapshot;
};

export function createShareToken(): string {
  return randomBytes(32).toString('base64url');
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isString = (value: unknown): value is string => typeof value === 'string';

const isCents = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);

const isTimestamp = (value: unknown): value is string =>
  isString(value) && !Number.isNaN(Date.parse(value));

function isRate(value: unknown): boolean {
  if (value === null) return true;
  return isRecord(value) && isString(value.rate) && isString(value.toCurrency);
}

const isStringArray = (
  value: unknown,
  check: (item: Record<string, unknown>) => boolean,
): boolean => Array.isArray(value) && value.every((item) => isRecord(item) && check(item));

/**
 * Validates the stored JSON shape. Anything unexpected (old/corrupt/tampered)
 * returns null so callers take the same unavailable path as a missing token.
 */
export function parseGroupPlanShareSnapshot(value: unknown): GroupPlanShareSnapshot | null {
  if (!isRecord(value)) return null;
  if (value.version !== 1 && value.version !== 2) return null;
  if (value.version === 2 && value.planView !== 'converted' && value.planView !== 'native') {
    return null;
  }
  if (
    !isString(value.groupName) ||
    !isString(value.sharedCurrency) ||
    !isTimestamp(value.sharedAt) ||
    !isTimestamp(value.expiresAt)
  ) {
    return null;
  }

  if (!isStringArray(value.members, (member) => isString(member.name))) return null;
  if (
    !isStringArray(
      value.expenses,
      (expense) =>
        (expense.note === null || isString(expense.note)) &&
        isTimestamp(expense.occurredAt) &&
        isString(expense.currency) &&
        isCents(expense.amountCents) &&
        isString(expense.paidByName) &&
        isStringArray(
          expense.splits,
          (split) => isString(split.name) && isCents(split.amountCents),
        ),
    )
  ) {
    return null;
  }
  if (
    !isStringArray(
      value.plan,
      (row) =>
        isString(row.debtorName) &&
        isString(row.creditorName) &&
        isString(row.currency) &&
        isCents(row.amountCents) &&
        (row.convertedCents === null || isCents(row.convertedCents)),
    )
  ) {
    return null;
  }
  if (!isRecord(value.rates) || !Object.values(value.rates).every((entry) => isRate(entry))) {
    return null;
  }
  if (
    !isStringArray(
      value.receiverTotals,
      (total) => isString(total.name) && isString(total.currency) && isCents(total.amountCents),
    )
  ) {
    return null;
  }
  if (
    !isStringArray(
      value.receiverConvertedTotals,
      (total) =>
        isString(total.name) && (total.convertedCents === null || isCents(total.convertedCents)),
    )
  ) {
    return null;
  }

  return value as unknown as GroupPlanShareSnapshot;
}

export async function loadPublicGroupPlanShare(
  token: string,
  now: Date = new Date(),
): Promise<GroupPlanShareSnapshot | null> {
  if (!token) return null;
  const row = await db.groupPlanShare.findUnique({
    where: { token },
    select: {
      snapshot: true,
      revokedAt: true,
      expiresAt: true,
      group: { select: { deletedAt: true } },
    },
  });
  if (!row) return null;
  if (row.revokedAt !== null) return null;
  if (row.expiresAt.getTime() <= now.getTime()) return null;
  if (row.group.deletedAt !== null) return null;
  return parseGroupPlanShareSnapshot(row.snapshot);
}

export async function listActiveGroupPlanShares(
  groupId: string,
  userId: string,
  now: Date = new Date(),
): Promise<ActiveGroupPlanShare[]> {
  const rows = await db.groupPlanShare.findMany({
    where: {
      groupId,
      createdById: userId,
      revokedAt: null,
      expiresAt: { gt: now },
    },
    select: { id: true, token: true, createdAt: true, expiresAt: true, snapshot: true },
    orderBy: { createdAt: 'desc' },
  });
  const links: ActiveGroupPlanShare[] = [];
  for (const row of rows) {
    const snapshot = parseGroupPlanShareSnapshot(row.snapshot);
    if (!snapshot) continue;
    links.push({
      id: row.id,
      token: row.token,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      snapshot,
    });
  }
  return links;
}
