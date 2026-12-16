import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { communications } from '../db/schema.js';

/**
 * The subject Today's "I followed up" logs (useJobSearchStore.logFollowUp).
 * Existing activity with this subject counts, so cards cleared before this
 * existed stay cleared.
 */
export const FOLLOW_UP_SUBJECT = 'Followed up (logged from Today)';

/** Each contact's latest "I followed up" for this user, by contact id. */
export function followedUpAtByContact(db: Db, userId: string): Map<string, string> {
  const rows = db
    .select({ contactId: communications.contactId, occurredAt: communications.occurredAt })
    .from(communications)
    .where(
      and(
        eq(communications.userId, userId),
        eq(communications.direction, 'outbound'),
        eq(communications.subject, FOLLOW_UP_SUBJECT),
      ),
    )
    .all();
  const latest = new Map<string, string>();
  for (const { contactId, occurredAt } of rows) {
    if (!contactId || Number.isNaN(Date.parse(occurredAt))) continue;
    const seen = latest.get(contactId);
    if (!seen || Date.parse(occurredAt) > Date.parse(seen)) latest.set(contactId, occurredAt);
  }
  return latest;
}

/**
 * True while "I followed up" is the newest word on this thread: nothing to chase
 * until the recruiter genuinely replies after it. A missing reply time means no
 * reply has been seen since the column was added.
 */
export function awaitingReplyAfterFollowUp(contact: {
  followedUpAt?: string | null;
  lastReplyAt?: string | null;
}): boolean {
  const followedUp = Date.parse(contact.followedUpAt ?? '');
  if (Number.isNaN(followedUp)) return false;
  const replied = Date.parse(contact.lastReplyAt ?? '');
  return Number.isNaN(replied) || replied <= followedUp;
}

/** A reply time that never moves backwards (re-processing older mail is harmless). */
export function laterReply(current: string | null, at: string): string {
  return current && Date.parse(current) >= Date.parse(at) ? current : at;
}
