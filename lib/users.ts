import db from '@/lib/db';
import { lockAndFindClaimMergeConflicts, mergeGhostIntoUser } from '@/lib/claims';
import { CURRENCIES } from '@/lib/currencies';

type AuthUser = {
  id: string;
  email?: string | null;
  user_metadata?: { name?: unknown; phone?: unknown; currency?: unknown };
};

// TODO(pre-launch): identity for "friend" contacts is not foolproof.
// - Name-only contacts (email: null) never merge when the person later signs up —
//   they stay as a standalone "people" row, so expenses attached to that row won't
//   follow the account. Only contacts created WITH an email are silently merged
//   here (email === identity, via exact match).
// - If the same person registers later with a different email, you get a duplicate
//   User row. Fine with a single user / no live data; revisit before launch.
// - Proposed future flow: a /auth/claim "is this you?" confirmation at signup that
//   matches by email (strong) and name (weak), plus notifying the person who added
//   the friend (adder-side confirmation).

// Find-or-create the authenticated user's row. If a name-only "contact" already
// exists with the same email, transfer its records to the new account and delete
// the ghost row so the same person doesn't end up split across two User accounts.
export async function ensureUserRow(user: AuthUser) {
  const { id, email } = user;
  const name =
    (user.user_metadata?.name as string | undefined)?.trim() || email?.split('@')[0] || 'User';
  const phone =
    typeof user.user_metadata?.phone === 'string' && user.user_metadata.phone.startsWith('+')
      ? user.user_metadata.phone.trim()
      : null;

  const metadataCurrency =
    typeof user.user_metadata?.currency === 'string' ? user.user_metadata.currency : null;
  const currency =
    metadataCurrency && metadataCurrency in CURRENCIES
      ? (metadataCurrency as keyof typeof CURRENCIES)
      : null;

  if (email) {
    const contact = await db.user.findUnique({ where: { email } });

    if (contact && contact.id !== id) {
      const merged = await db.$transaction(
        async (tx) => {
          await tx.user.upsert({
            where: { id },
            create: {
              id,
              name,
              phone,
              currency: currency ?? 'HKD',
              isRegistered: true,
              email: null,
            },
            update: {},
          });

          // Auth must never fail because the ledger needs a human decision. If
          // the merge would create a payer self-share, leave the ghost in place
          // and make sure a pending claim exists so /auth/claim can explain it.
          const conflicts = await lockAndFindClaimMergeConflicts(tx, contact.id, id);
          if (conflicts.length > 0) {
            await tx.userClaim.createMany({
              data: [{ userId: id, ghostId: contact.id }],
              skipDuplicates: true,
            });
            return false;
          }

          await mergeGhostIntoUser(tx, contact.id, id);
          await tx.user.update({ where: { id }, data: { email } });
          return true;
        },
        { timeout: 20_000 },
      );
      return { merged, email };
    }
  }

  const existing = await db.user.findUnique({ where: { id } });

  if (!existing) {
    await db.user.create({
      data: {
        id,
        email: email ?? null,
        name,
        phone,
        currency: currency ?? 'HKD',
        isRegistered: true,
      },
    });
  } else {
    const updateData: { isRegistered: true; phone?: string; currency?: string } = {
      isRegistered: true,
    };
    if (phone) updateData.phone = phone;
    if (currency) updateData.currency = currency;
    await db.user.update({ where: { id }, data: updateData });
  }

  return { merged: false as const, email: email ?? null };
}

// Create a lightweight contact (name, optional email) for splitting directly
// with someone who doesn't have an account yet. Dedupes against existing users.
export async function addContact(input: {
  ownerId: string;
  name: string;
  email?: string | null;
  phone?: string | null;
}) {
  const name = input.name.trim();
  const email = input.email?.trim() || null;
  const phone = input.phone?.trim() || null;

  if (!name) {
    return { error: 'Enter a name.' };
  }

  if (phone && !phone.startsWith('+')) {
    return { error: 'Enter a valid phone number.' };
  }

  if (email) {
    const existing = await db.user.findFirst({ where: { email, deletedAt: null } });
    if (existing) {
      if (existing.id === input.ownerId) {
        return { error: "That's your own email." };
      }
      await db.contact.upsert({
        where: { ownerId_contactId: { ownerId: input.ownerId, contactId: existing.id } },
        create: { ownerId: input.ownerId, contactId: existing.id },
        update: {},
      });
      if (phone) {
        await db.user.updateMany({ where: { id: existing.id, phone: null }, data: { phone } });
      }
      return {
        contact: {
          id: existing.id,
          name: existing.name,
          email: existing.email,
          isRegistered: existing.isRegistered,
        },
      };
    }
  }

  const contact = await db.user.create({
    data: { name, email, phone },
    select: { id: true, name: true },
  });
  await db.contact.create({ data: { ownerId: input.ownerId, contactId: contact.id } });

  return { contact: { id: contact.id, name: contact.name, email: null, isRegistered: false } };
}

export type AddContactResult = Awaited<ReturnType<typeof addContact>>;
