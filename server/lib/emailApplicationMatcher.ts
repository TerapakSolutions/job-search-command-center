import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { applications, contacts, emailApplicationLinks } from '../db/schema.js';
import type { ApplicationMatch, ApplicationMatchResult } from './emailAutomationTypes.js';
import {
  MATCH_AMBIGUITY_GAP,
  MATCH_CONFIDENCE_THRESHOLD,
} from './emailAutomationTypes.js';
import { isUnknownRole } from './emailAutomationMessages.js';
import { isAutoArchived } from './emailPipelineAutomation.js';

function normalize(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenOverlap(a: string, b: string): number {
  const tokensA = new Set(normalize(a).split(' ').filter(Boolean));
  const tokensB = new Set(normalize(b).split(' ').filter(Boolean));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let overlap = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) overlap += 1;
  }
  return overlap / Math.max(tokensA.size, tokensB.size);
}

function companyMatchScore(emailCompany: string, appCompany: string): number {
  const a = normalize(emailCompany);
  const b = normalize(appCompany);
  if (!a || !b) return 0;
  if (a === b) return 30;
  if (a.includes(b) || b.includes(a)) return 25;
  return Math.round(tokenOverlap(a, b) * 20);
}

export function roleMatchScore(emailRole: string, appRole: string): number {
  const a = normalize(emailRole);
  const b = normalize(appRole);
  if (!a || !b) return 0;
  if (a === b) return 25;
  if (a.includes(b) || b.includes(a)) return 20;
  return Math.round(tokenOverlap(a, b) * 18);
}

function recruiterMatchScore(
  emailRecruiter: string | null,
  contactName: string,
): number {
  if (!emailRecruiter) return 0;
  const a = normalize(emailRecruiter);
  const b = normalize(contactName);
  if (!a || !b) return 0;
  if (a === b) return 15;
  if (a.includes(b) || b.includes(a)) return 12;
  return Math.round(tokenOverlap(a, b) * 10);
}

// Automated senders (applicant-tracking systems, no-reply mailboxes) send for
// many employers, so their address says nothing about which application an
// email is about. An employer's own talent@ or careers@ address does.
const AUTOMATED_LOCAL_PART =
  /(?:^|[._+-])(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|mailer-daemon)(?:$|[._+-])/;
const ATS_DOMAINS = [
  'ashbyhq.com',
  'greenhouse.io',
  'greenhouse-mail.io',
  'myworkday.com',
  'lever.co',
  'smartrecruiters.com',
  'icims.com',
  'jobvite.com',
  'workablemail.com',
];

export function isNoReplyAddress(email: string): boolean {
  return AUTOMATED_LOCAL_PART.test(email.split('@')[0]);
}

export function isAutomatedSender(email: string): boolean {
  if (!email) return true;
  const [, domain = ''] = email.split('@');
  if (isNoReplyAddress(email)) return true;
  return ATS_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

// A person (an agency recruiter) saved on applications at more than one
// company: their address finds those applications but scores none of them.
function isMultiCompanyContact(
  email: string,
  userContacts: Array<typeof contacts.$inferSelect>,
  apps: Array<typeof applications.$inferSelect>,
): boolean {
  const companies = new Set(
    userContacts
      .filter((c) => c.email.trim().toLowerCase() === email && c.applicationId)
      .map((c) => normalize(apps.find((a) => a.id === c.applicationId)?.company)),
  );
  companies.delete('');
  return companies.size > 1;
}

// The lowest company score that makes an application a candidate. Equal
// names score 30 and one name inside the other 25; a partial word overlap
// ("Acme Bank" / "Bank of Globex") scores below this.
const COMPANY_CANDIDATE_MIN = 20;

export interface MatchEmailInput {
  inboundEmailId: string;
  fromEmail: string;
  companyName: string | null;
  positionTitle: string | null;
  recruiterName: string | null;
  /** Used by the booking rule below. */
  classification?: string | null;
  subject?: string | null;
  /** The job seeker's own addresses and name, never a booking's counterparty. */
  ownEmails?: string[];
  ownName?: string | null;
}

// Emails that book or request a meeting with a recruiter you already know.
const BOOKING_CLASSIFICATIONS = new Set(['Scheduling', 'Interview Request']);
/** A booking is matched against all roles at once, so it needs the full list. */
export function isBookingClassification(classification: string | null | undefined): boolean {
  return BOOKING_CLASSIFICATIONS.has(classification ?? '');
}
const BOOKING_MATCH_CONFIDENCE = 75;
const CLOSED_STATUSES = new Set(['rejected', 'ghosted']);
// A role archived only for being quiet still counts as open: an email reopens it.
function isClosed(app: typeof applications.$inferSelect): boolean {
  return CLOSED_STATUSES.has(app.status) && !isAutoArchived(app);
}
// An Application Confirmation announces a NEW application: it can only join an
// existing one that is still open and whose role is the same. Titles that share
// one weak word ("Senior ...") score about 4; spelling variants of one title
// ("Sr." vs "Senior", "II" vs "2") score 11-12. The floor sits between them.
const NEW_APPLICATION_CLASSIFICATION = 'Application Confirmation';
const CONFIRMATION_ROLE_FLOOR = 8;

// Words for a level or a work arrangement, which don't tell one role from another.
const COMMON_TITLE_WORDS = new Set(
  (
    'sr senior jr junior vp svp evp vice president i ii iii iv v 1 2 3 4 5 and of the for ' +
    'remote hybrid onsite on site contract full part time us usa'
  ).split(' '),
);

/** Does `title` have a word of its own that `other` lacks, even inside a longer word? */
function hasOwnWord(title: string, other: string): boolean {
  const otherTitle = normalize(other);
  return normalize(title)
    .split(' ')
    .some((word) => !COMMON_TITLE_WORDS.has(word) && !otherTitle.includes(word));
}

/**
 * True when the title an email names is exactly that of another application at
 * the same company, open or closed, and each title has a word the other lacks.
 * Otherwise it may be this role spelled another way ("Sr.", no team name).
 */
export function namesAnotherApplication(
  email: Pick<MatchEmailInput, 'companyName' | 'positionTitle' | 'subject'>,
  app: typeof applications.$inferSelect,
  apps: Array<typeof applications.$inferSelect>,
): boolean {
  const { companyName, positionTitle } = email;
  if (!companyName || !positionTitle || isUnknownRole(positionTitle) || isUnknownRole(app.roleTitle)) return false;
  if (!hasOwnWord(app.roleTitle, positionTitle) || !hasOwnWord(positionTitle, app.roleTitle)) return false;
  if (normalize(email.subject).includes(normalize(app.roleTitle))) return false;
  return apps.some(
    (other) =>
      normalize(other.roleTitle) === normalize(positionTitle) &&
      companyMatchScore(other.company, app.company) >= COMPANY_CANDIDATE_MIN &&
      companyMatchScore(companyName, other.company) >= companyMatchScore(companyName, app.company),
  );
}

export function isNewApplicationClassification(classification: string | null | undefined): boolean {
  return classification === NEW_APPLICATION_CLASSIFICATION;
}

/**
 * A calendar invite often names only the people: the company is the
 * recruiter's firm and there is no role. When it names, by full name, a
 * contact saved on exactly one open application, that is the application.
 * Two or more such applications: no guess.
 */
function matchBookingByContact(
  input: MatchEmailInput,
  apps: Array<typeof applications.$inferSelect>,
  userContacts: Array<typeof contacts.$inferSelect>,
): ApplicationMatch | null {
  if (!isBookingClassification(input.classification)) return null;
  // A recruiter "name" that is an address is the no-reply sender again.
  const recruiter = input.recruiterName?.includes('@') ? '' : normalize(input.recruiterName);
  const subject = ` ${normalize(input.subject)} `;
  // An email that names a role is about that role: the recruiter's other
  // application only counts if its role fits (issue #14).
  const namedRole =
    input.positionTitle && !isUnknownRole(input.positionTitle) ? input.positionTitle : null;
  const openApps = new Map(
    apps
      .filter((app) => !isClosed(app))
      .filter((app) => !namedRole || roleMatchScore(namedRole, app.roleTitle) > 0)
      .map((app) => [app.id, app]),
  );

  // Every invite names the job seeker too ("Jordan Avery and …").
  const ownEmails = new Set((input.ownEmails ?? []).map((e) => e.trim().toLowerCase()));
  const ownName = normalize(input.ownName);

  const named = userContacts.filter((contact) => {
    if (!contact.applicationId || !openApps.has(contact.applicationId)) return false;
    if (contact.name.includes('@')) return false;
    const name = normalize(contact.name);
    if (name.split(' ').length < 2) return false;
    if (ownEmails.has(contact.email.trim().toLowerCase()) || (ownName && name === ownName)) {
      return false;
    }
    return name === recruiter || subject.includes(` ${name} `);
  });
  const appIds = new Set(named.map((contact) => contact.applicationId!));
  if (appIds.size !== 1) return null;

  const app = openApps.get([...appIds][0])!;
  return {
    applicationId: app.id,
    company: app.company,
    roleTitle: app.roleTitle,
    status: app.status,
    confidence: BOOKING_MATCH_CONFIDENCE,
    matchReasons: [`Booking with your contact ${named[0].name}`],
  };
}

export interface MatchData {
  apps: Array<typeof applications.$inferSelect>;
  userContacts: Array<typeof contacts.$inferSelect>;
}

/** What every match reads. Load it once when matching many emails. */
export function loadMatchData(db: Db, userId: string): MatchData {
  return {
    apps: db.select().from(applications).where(eq(applications.userId, userId)).all(),
    userContacts: db.select().from(contacts).where(eq(contacts.userId, userId)).all(),
  };
}

export function matchEmailToApplications(
  db: Db,
  userId: string,
  input: MatchEmailInput,
  { apps, userContacts }: MatchData = loadMatchData(db, userId),
): ApplicationMatchResult {

  // A manual link wins. It is resolved against this user's applications only,
  // so a link can never surface another user's application.
  const link = db
    .select({ applicationId: emailApplicationLinks.applicationId })
    .from(emailApplicationLinks)
    .where(
      and(
        eq(emailApplicationLinks.userId, userId),
        eq(emailApplicationLinks.inboundEmailId, input.inboundEmailId),
      ),
    )
    .all()[0];
  const linkedApp = link ? apps.find((app) => app.id === link.applicationId) : undefined;
  if (linkedApp) {
    const linkedMatch: ApplicationMatch = {
      applicationId: linkedApp.id,
      company: linkedApp.company,
      roleTitle: linkedApp.roleTitle,
      status: linkedApp.status,
      confidence: 100,
      matchReasons: ['Linked by you'],
    };
    return {
      matches: [linkedMatch],
      bestMatch: linkedMatch,
      requiresManualSelection: false,
      linkedApplicationId: linkedApp.id,
    };
  }

  const fromEmail = input.fromEmail.trim().toLowerCase();
  const senderIsPerson = !isAutomatedSender(fromEmail);
  const senderScores = senderIsPerson && !isMultiCompanyContact(fromEmail, userContacts, apps);
  const matches: ApplicationMatch[] = [];

  for (const app of apps) {
    // An email that names a role is about that role: an application for a
    // different known role at the same company is not a candidate, however
    // well the sender and company match (same rule as the booking path).
    if (
      !isUnknownRole(input.positionTitle) &&
      !isUnknownRole(app.roleTitle) &&
      roleMatchScore(input.positionTitle ?? '', app.roleTitle) === 0
    ) {
      continue;
    }

    if (isNewApplicationClassification(input.classification)) {
      if (isClosed(app)) continue;
      if (
        !isUnknownRole(input.positionTitle) &&
        !isUnknownRole(app.roleTitle) &&
        roleMatchScore(input.positionTitle ?? '', app.roleTitle) < CONFIRMATION_ROLE_FLOOR
      ) {
        continue;
      }
    }

    const reasons: string[] = [];
    let score = 0;

    const appContacts = userContacts.filter((c) => c.applicationId === app.id);
    const personContact = senderIsPerson
      ? appContacts.find((c) => c.email.trim().toLowerCase() === fromEmail)
      : undefined;

    // An email that names its company is about that company. Another
    // company's application is a candidate only through a person's own
    // address saved on it (an agency recruiter), never through a similar
    // role title or a shared no-reply sender.
    if (
      input.companyName &&
      !personContact &&
      companyMatchScore(input.companyName, app.company) < COMPANY_CANDIDATE_MIN
    ) {
      continue;
    }

    const emailContact = senderScores ? personContact : undefined;
    if (emailContact) {
      score += 40;
      reasons.push(`Sender email matches contact ${emailContact.name}`);
    }

    if (input.companyName) {
      const companyScore = companyMatchScore(input.companyName, app.company);
      if (companyScore > 0) {
        score += companyScore;
        reasons.push(`Company match: ${app.company}`);
      }
    }

    if (input.positionTitle) {
      const roleScore = roleMatchScore(input.positionTitle, app.roleTitle);
      if (roleScore > 0) {
        score += roleScore;
        reasons.push(`Role match: ${app.roleTitle}`);
      }
    }

    // A recruiter "name" that is an address is the no-reply sender again.
    if (input.recruiterName && !input.recruiterName.includes('@')) {
      for (const contact of appContacts) {
        const recruiterScore = recruiterMatchScore(
          input.recruiterName,
          contact.name,
        );
        if (recruiterScore > 0) {
          score += recruiterScore;
          reasons.push(`Recruiter name matches contact ${contact.name}`);
          break;
        }
      }
    }

    const companyScore = input.companyName
      ? companyMatchScore(input.companyName, app.company)
      : 0;
    const roleScore = input.positionTitle
      ? roleMatchScore(input.positionTitle, app.roleTitle)
      : 0;
    if (companyScore >= 25 && roleScore >= 20) {
      score += 15;
      reasons.push('Strong company and role match');
    }

    if (score > 0) {
      matches.push({
        applicationId: app.id,
        company: app.company,
        roleTitle: app.roleTitle,
        status: app.status,
        confidence: Math.min(score, 100),
        matchReasons: reasons,
      });
    }
  }

  matches.sort((a, b) => b.confidence - a.confidence);

  const bestMatch = matches[0] ?? null;
  const secondMatch = matches[1] ?? null;
  const requiresManualSelection =
    matches.length > 1 &&
    bestMatch !== null &&
    secondMatch !== null &&
    bestMatch.confidence - secondMatch.confidence < MATCH_AMBIGUITY_GAP;

  const confidentMatch =
    bestMatch && bestMatch.confidence >= MATCH_CONFIDENCE_THRESHOLD && !requiresManualSelection
      ? bestMatch
      : null;

  // Only when the usual signals found nothing confident and nothing ambiguous.
  if (!confidentMatch && !requiresManualSelection) {
    const booking = matchBookingByContact(input, apps, userContacts);
    if (booking) {
      return {
        matches: [booking, ...matches.filter((m) => m.applicationId !== booking.applicationId)],
        bestMatch: booking,
        requiresManualSelection: false,
        linkedApplicationId: null,
      };
    }
  }

  return {
    matches,
    // A single candidate is not exempt from MATCH_CONFIDENCE_THRESHOLD: being
    // the only application scored above zero does not make a weak match (e.g.
    // a sender-email-to-linked-contact hit alone, with no company/role
    // correlation) trustworthy. Requiring the same threshold regardless of
    // matches.length prevents auto-attaching to an unrelated application just
    // because it happened to be the only candidate. See issue #14.
    bestMatch:
      bestMatch && bestMatch.confidence >= MATCH_CONFIDENCE_THRESHOLD && !requiresManualSelection
        ? bestMatch
        : null,
    requiresManualSelection,
    linkedApplicationId: null,
  };
}

export function findDuplicateApplication(
  db: Db,
  userId: string,
  companyName: string | null,
  positionTitle: string | null,
  options: {
    classification?: string | null;
    /** Day the confirmation was sent (YYYY-MM-DD), for role-less confirmations. */
    confirmationDate?: string | null;
  } = {},
): string | null {
  if (!companyName) return null;
  const newApplication = isNewApplicationClassification(options.classification);
  const emailRoleUnknown = !positionTitle || isUnknownRole(positionTitle);
  const apps = db
    .select()
    .from(applications)
    .where(eq(applications.userId, userId))
    .all();

  const normalizedCompany = normalize(companyName);
  for (const app of apps) {
    // A confirmation is a new application: a closed one is not its duplicate.
    if (isNewApplicationClassification(options.classification) && isClosed(app)) {
      continue;
    }
    const companyScore = companyMatchScore(companyName, app.company);
    if (companyScore < 20) continue;
    // A confirmation that doesn't name the role can't be told apart from
    // another application at the same company by role, so use the day: the
    // same day is a re-forward of the same confirmation; a different day is
    // a new application (two role-less confirmations from one employer).
    // The same holds when the application's own role is unknown: a
    // confirmation naming its role on a later day is another application.
    if (
      newApplication &&
      (emailRoleUnknown || isUnknownRole(app.roleTitle)) &&
      options.confirmationDate &&
      app.dateApplied &&
      app.dateApplied.slice(0, 10) !== options.confirmationDate
    ) {
      continue;
    }
    if (positionTitle && !isUnknownRole(positionTitle)) {
      const roleScore = roleMatchScore(positionTitle, app.roleTitle);
      if (roleScore >= 15) return app.id;
      // Both roles known and different: a second application at the same
      // company (e.g. 3 confirmations from one employer), not a duplicate.
      if (!isUnknownRole(app.roleTitle)) continue;
    }
    if (normalize(app.company) === normalizedCompany) {
      return app.id;
    }
    if (companyScore >= 25 && isUnknownRole(app.roleTitle)) {
      return app.id;
    }
  }
  return null;
}
