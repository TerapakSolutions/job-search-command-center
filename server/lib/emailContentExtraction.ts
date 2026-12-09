const ATS_PLATFORM_NAMES = new Set([
  'workday',
  'greenhouse',
  'lever',
  'ashby',
  'icims',
  'taleo',
  'jobvite',
  'smartrecruiters',
]);

const ATS_EMAIL_SUFFIXES = [
  'myworkday.com',
  'workday.com',
  'greenhouse.io',
  'us.greenhouse-mail.io',
  'lever.co',
  'ashbyhq.com',
  'icims.com',
  'taleo.net',
];

export function isAtsPlatformCompany(company: string | null | undefined): boolean {
  const trimmed = company?.trim();
  if (!trimmed) return false;
  return ATS_PLATFORM_NAMES.has(trimmed.toLowerCase());
}

export function isAtsSenderEmail(email: string | null | undefined): boolean {
  const domain = email?.split('@')[1]?.toLowerCase() ?? '';
  if (!domain) return false;
  return ATS_EMAIL_SUFFIXES.some(
    (suffix) => domain === suffix || domain.endsWith(`.${suffix}`),
  );
}

// Generic sender local-parts that are never the employer name.
const GENERIC_SENDER_LOCAL_PARTS = new Set([
  'noreply', 'no-reply', 'donotreply', 'do-not-reply', 'notifications',
  'notification', 'mailer', 'mailer-daemon', 'info', 'hr', 'recruiting',
  'recruitment', 'careers', 'jobs', 'talent', 'support', 'hello', 'team',
  'apply', 'applications', 'candidate', 'candidates', 'admin', 'help',
]);

// Some ATS platforms send from an address whose account tenant IS the
// employer. Workday notifications come from "{tenant}@myworkday.com"
// (e.g. chamberlain@myworkday.com => Chamberlain), where the sender domain
// alone would otherwise be dismissed as an ATS.
export function extractEmployerFromAtsSender(
  email: string | null | undefined,
): string | null {
  if (!email) return null;
  const [localRaw, domain] = email.toLowerCase().split('@');
  const local = (localRaw ?? '').replace(/\+.*$/, '');
  if (domain !== 'myworkday.com' && domain !== 'workday.com') return null;
  if (!local || local.length < 2 || GENERIC_SENDER_LOCAL_PARTS.has(local)) {
    return null;
  }
  return local.charAt(0).toUpperCase() + local.slice(1);
}

export function isInterviewConfirmationText(text: string): boolean {
  const normalized = text.toLowerCase();
  return (
    /interview confirmation/.test(normalized) ||
    /confirmed for (?:your )?interview/.test(normalized) ||
    /your interview (?:has been |is )?confirmed/.test(normalized) ||
    /interview has been confirmed/.test(normalized) ||
    /interview is confirmed/.test(normalized) ||
    // A calendar invite for a meeting that is titled as an interview
    // (e.g. "Virtual Interview - …" + Zoom's "inviting you to a scheduled Zoom
    // meeting"). Only invite boilerplate counts: a bare meeting link also
    // appears in "want to schedule an interview" requests that need a reply.
    // Add Teams/Meet wording when a real invite of theirs arrives.
    (/\binterview\b/.test(normalized) &&
      /is inviting you to a scheduled zoom meeting/.test(normalized))
  );
}

// Calendar invitations and booking notices (Google Calendar, Calendly,
// Outlook-style "Invitation:" subjects). They describe a booked meeting and
// need no reply. "Invitation to apply" is not one: the subject needs the colon.
const CALENDAR_INVITE_SUBJECT =
  /^(?:(?:fw|fwd|re):\s*)*(?:invitation|updated invitation|invitation updated|accepted|new event):/i;
const CALENDAR_INVITE_BODY =
  /sent by google calendar|invitation from google calendar|powered by calendly\.com|a new event has been scheduled/i;

// A cancelled or declined event: no reply needed, but no meeting to book.
const CANCELLED_EVENT_SUBJECT = /^(?:(?:fw|fwd|re):\s*)*(?:canceled|cancelled|declined)\b/i;

export function isCancelledEvent(subject: string): boolean {
  return CANCELLED_EVENT_SUBJECT.test(subject.trim());
}

export function isCalendarInvite(input: { subject: string; textBody: string }): boolean {
  return (
    CALENDAR_INVITE_SUBJECT.test(input.subject.trim()) || CALENDAR_INVITE_BODY.test(input.textBody)
  );
}

export function extractEmployerFromSubject(subject: string): string | null {
  const trimmed = subject.trim();
  if (!trimmed) return null;

  const pipeMatch = trimmed.match(
    /^(.+?)\s*[|]\s*Interview Confirmation(?:\s+for\s+(.+?))?$/i,
  );
  if (pipeMatch) {
    const company = pipeMatch[1]?.trim();
    if (company && !isAtsPlatformCompany(company)) {
      return company;
    }
  }

  const dashMatch = trimmed.match(
    /^(.+?)\s*[-–—]\s*Interview Confirmation(?:\s+for\s+(.+?))?$/i,
  );
  if (dashMatch) {
    const company = dashMatch[1]?.trim();
    if (company && !isAtsPlatformCompany(company)) {
      return company;
    }
  }

  const forCompanyMatch = trimmed.match(
    /Interview Confirmation(?:\s+for\s+|\s*:\s*)(.+?)(?:\s+(?:on|at|with)\s|$)/i,
  );
  if (forCompanyMatch) {
    const candidate = forCompanyMatch[1]?.trim();
    if (candidate && !isAtsPlatformCompany(candidate)) {
      return candidate;
    }
  }

  // Application-confirmation subjects: "Thank you for applying to {Company}",
  // "Thanks for applying to {Company}", "Your application to {Company}",
  // "Your application to {Role} at {Company}".
  // Only "to"/"at" connectors (never "for", which introduces a role, e.g.
  // "application for the Data Analyst position").
  const applyingMatch = trimmed.match(
    /\bappl(?:ying|ication)\s+(?:to|at)\s+(.+?)(?:\s+for\b|\s*[-–—|(:]|$)/i,
  );
  if (applyingMatch) {
    // "Your application to {Role} at {Company}": the company follows the last "at".
    const captured = applyingMatch[1]?.trim() ?? '';
    const roleAtCompany = captured.match(/^.+\s+at\s+(.+)$/i);
    const candidate = (roleAtCompany?.[1] ?? captured).trim().replace(/[.!,]+$/, '');
    if (candidate && !isAtsPlatformCompany(candidate)) {
      return candidate;
    }
  }

  return null;
}

export function extractRoleFromInterviewSubject(subject: string): string | null {
  const trimmed = subject.trim();
  if (!trimmed) return null;

  const pipeMatch = trimmed.match(
    /^.+?\s*[|]\s*Interview Confirmation(?:\s+for\s+(.+?))?$/i,
  );
  if (pipeMatch?.[1]?.trim()) {
    return pipeMatch[1].trim();
  }

  const dashMatch = trimmed.match(
    /^.+?\s*[-–—]\s*Interview Confirmation(?:\s+for\s+(.+?))?$/i,
  );
  if (dashMatch?.[1]?.trim()) {
    return dashMatch[1].trim();
  }

  const forRoleMatch = trimmed.match(
    /Interview Confirmation(?:\s+for\s+|\s*:\s*)(.+)$/i,
  );
  if (forRoleMatch?.[1]?.trim()) {
    return forRoleMatch[1].trim();
  }

  return null;
}

// Role from a confirmation BODY when the subject names none, e.g. Ashby's
// "We've received your application for the {Role} role at {Company}!".
// The first phrase is matched as before. The other phrasings ("apply for the
// {Role} role here at {Company}", "interest in the {Role} position",
// "application for the position of {Role}") also open ordinary sentences
// ("apply for the right role in the future"), and this reader runs on
// rejections and recruiter mail too, so there the capture must be shaped like
// a title: capitalised words, joined only by commas and small connectors. A
// parenthetical is part of it ("(Remote)") unless it holds a requisition ID.
const TITLE_ABBREVIATION = '(?:Sr|Jr|Assoc|Asst|Mgr|Dir|Eng|Engr|Dept|Mgmt|Exec)\\.';
const TITLE_WORD = `(?:${TITLE_ABBREVIATION}|[A-Z0-9][\\w&+#'’/-]*|\\([^)\\n\\d]{1,30}\\))`;
const TITLE_CONNECTOR = '(?:of|and|for|in|to|&|-|–|—|/|\\|)';
// Words of a title sit on one line: a line break ends it, so the next line's
// first word ("Best regards") is never pulled in.
const TITLE_NEXT_WORD = `(?:,?[ \\t]+(?:${TITLE_CONNECTOR}[ \\t]+)*${TITLE_WORD})`;
const TITLE = `${TITLE_WORD}${TITLE_NEXT_WORD}*`;
// One capitalised word before "role" is as often a company or a work type
// ("the Globex position", "the Remote role") as a title: ask for two.
const TITLE_OF_TWO_WORDS = `${TITLE_WORD}${TITLE_NEXT_WORD}+`;
// "position of {Role}" has no closing "role" word, so the title must be
// followed by punctuation, a line end or a word that cannot continue it.
const AFTER_TITLE = '(?=[ \\t]*(?:[.,;:!?(\\n]|$)|[ \\t]+(?:at|with|here|has|have|was|is|and)\\b)';
const APPLICATION_BODY_ROLE_PATTERNS = [
  /\byour application for the\s+(.+?)\s+(?:role|position)\b/i,
  new RegExp(
    `\\b(?:(?:[Yy]our application|[Aa]ppl(?:y|ying|ied))\\s+for|[Ii]nterest(?:ed)?\\s+in)\\s+the\\s+(${TITLE_OF_TWO_WORDS})\\s+(?:role|position)\\b`,
  ),
  new RegExp(
    `\\b[Aa]pplication\\s+for\\s+the\\s+(?:role|position)\\s+of\\s+(${TITLE})${AFTER_TITLE}`,
  ),
];

export function extractRoleFromApplicationBody(textBody: string): string | null {
  for (const pattern of APPLICATION_BODY_ROLE_PATTERNS) {
    const role = textBody.match(pattern)?.[1]?.trim();
    if (role && role.length <= 80) return role;
  }
  return null;
}

// Role from acknowledgement-style subjects where the title sits after the
// acknowledgement phrase, e.g. "Job Application Acknowledgement - Director,
// Generative AI & Intelligent Automation, J0526-0580" -> "Director,
// Generative AI & Intelligent Automation". Used as a fallback when the
// standard "{Company} | {Role}" / interview patterns don't match.
export function extractRoleFromAcknowledgementSubject(subject: string): string | null {
  let s = subject.trim();
  if (!s) return null;
  s = s.replace(/^\s*(?:fwd?|re):\s*/i, '').trim();

  const match = s.match(
    /(?:acknowledgement|acknowledgment|application received|thanks for applying|thank you for your application)\s*[-–—:]\s*(.+)$/i,
  );
  let role = match?.[1]?.trim();
  if (!role) return null;

  // Strip a trailing requisition/job-ID token (e.g. ", J0526-0580",
  // "REQ-12345") — must contain 2+ digits so plain trailing words like
  // "Automation" are never eaten.
  role = role.replace(/[,\s]+[A-Za-z]{0,4}-?\d{2,}[-\w]*$/, '').trim();
  role = role.replace(/[\s,;:.\-–—]+$/, '').trim();
  return role || null;
}

export function inferEmployerFromSenderEmail(email: string | null | undefined): string | null {
  if (!email || isAtsSenderEmail(email)) return null;
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  if (
    !domain ||
    domain.includes('gmail') ||
    domain.includes('yahoo') ||
    domain.includes('hotmail') ||
    domain.includes('outlook')
  ) {
    return null;
  }

  const root = domain.split('.')[0];
  if (!root || root.length < 2) return null;
  const company = root.charAt(0).toUpperCase() + root.slice(1);
  return isAtsPlatformCompany(company) ? null : company;
}

export function resolveEmployerCompany(input: {
  companyName?: string | null;
  originalCompany?: string | null;
  subject?: string | null;
  senderEmail?: string | null;
}): string | null {
  const subject = input.subject?.trim() ?? '';
  const fromSubject = subject ? extractEmployerFromSubject(subject) : null;
  if (fromSubject) return fromSubject;

  for (const candidate of [input.companyName, input.originalCompany]) {
    const trimmed = candidate?.trim();
    if (trimmed && !isAtsPlatformCompany(trimmed)) {
      return trimmed;
    }
  }

  // ATS senders where the tenant is the employer (Workday: {tenant}@myworkday.com).
  const fromAtsSender = extractEmployerFromAtsSender(input.senderEmail);
  if (fromAtsSender) return fromAtsSender;

  const fromEmail = inferEmployerFromSenderEmail(input.senderEmail);
  if (fromEmail) return fromEmail;

  return null;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

// Optional weekday prefix ("Tuesday "), month name, day, optional year, then a
// time within the same line. Handles both inline phrasing
// ("... confirmed for Tuesday July 7, 6:00pm EST ...") and labeled lines
// ("Date/Time: Jul 7, 2026 6:00pm-7:00pm (GMT-04:00) ..."). The `\d{4}` year is
// optional because inline phrasing often omits it; it is then inferred from any
// full year elsewhere in the email.
const DATE_TIME_RE =
  /(?:(?:mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)[a-z]*,?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?[^\n]{0,40}?(\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)/gi;

// Date without an accompanying time (year required to avoid spurious matches).
const DATE_ONLY_RE =
  /(?:(?:mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)[a-z]*,?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})/i;

function parseTimeToken(token: string): { hour: number; minute: number } | null {
  const m = token.match(/(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/i);
  if (!m) return null;
  let hour = Number.parseInt(m[1], 10);
  const minute = m[2] ? Number.parseInt(m[2], 10) : 0;
  if (m[3].toLowerCase() === 'p' && hour < 12) hour += 12;
  if (m[3].toLowerCase() === 'a' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

// Fixed-offset minutes for common US timezone abbreviations. Literal mapping
// (EST is -5 even in July): without a tz database an abbreviation cannot be
// daylight-resolved, and an explicit GMT±hh:mm offset — which Zoom-style
// "Date/Time:" lines include — is preferred over abbreviations whenever both
// appear anywhere in the email. The .ics attachment's DTSTART;TZID remains the
// fully authoritative future source (deferred follow-up from the extraction
// fix).
const TZ_ABBREVIATION_OFFSET_MINUTES: Record<string, number> = {
  utc: 0,
  gmt: 0,
  est: -300,
  edt: -240,
  cst: -360,
  cdt: -300,
  mst: -420,
  mdt: -360,
  pst: -480,
  pdt: -420,
};

// Reads a timezone signal from the text immediately following a matched time
// (rest of the same line): an explicit "GMT-04:00"-style offset, or a known
// abbreviation like "EST". Returns minutes east of UTC, plus whether the
// signal was an explicit offset (more trustworthy than an abbreviation).
function extractOffsetMinutes(
  context: string,
): { minutes: number; explicit: boolean } | null {
  const gmt = context.match(/(?:GMT|UTC)\s*([+-])\s*(\d{1,2}):?(\d{2})/i);
  if (gmt) {
    const sign = gmt[1] === '-' ? -1 : 1;
    return {
      minutes: sign * (Number.parseInt(gmt[2], 10) * 60 + Number.parseInt(gmt[3], 10)),
      explicit: true,
    };
  }
  const abbr = context.match(/\b(UTC|GMT|EST|EDT|CST|CDT|MST|MDT|PST|PDT)\b/i);
  if (abbr) {
    return {
      minutes: TZ_ABBREVIATION_OFFSET_MINUTES[abbr[1].toLowerCase()],
      explicit: false,
    };
  }
  return null;
}

// Build an ISO instant from calendar components. With a timezone offset the
// result is the true instant; without one the wall-clock time is kept as UTC
// (previous behavior), which at least holds the calendar DATE stable
// regardless of the server timezone.
function buildIso(
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
  offsetMinutes: number | null,
): string | null {
  if (day < 1 || day > 31) return null;
  const utcMs =
    Date.UTC(year, monthIndex, day, hour, minute) -
    (offsetMinutes ?? 0) * 60 * 1000;
  const parsed = new Date(utcMs);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function extractInterviewDatetime(text: string): string | null {
  const yearMatch = text.match(/\b(20\d{2})\b/);
  const fallbackYear = yearMatch ? Number.parseInt(yearMatch[1], 10) : null;

  interface Candidate {
    iso: string;
    offset: { minutes: number; explicit: boolean } | null;
  }
  const candidates: Candidate[] = [];

  DATE_TIME_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DATE_TIME_RE.exec(text)) !== null) {
    const monthIndex = MONTH_INDEX[match[1].slice(0, 3).toLowerCase()];
    const day = Number.parseInt(match[2], 10);
    const year = match[3] ? Number.parseInt(match[3], 10) : fallbackYear;
    const time = parseTimeToken(match[4]);
    if (monthIndex === undefined || !year || !time) continue;

    // Timezone signal, if any, sits after the time on the same line
    // ("6:00pm EST - ...", "6:00pm-7:00pm (GMT-04:00) ...").
    const matchEnd = match.index + match[0].length;
    const lineEnd = text.indexOf('\n', matchEnd);
    const context = text.slice(matchEnd, lineEnd === -1 ? matchEnd + 80 : lineEnd);
    const offset = extractOffsetMinutes(context);

    const iso = buildIso(year, monthIndex, day, time.hour, time.minute, offset?.minutes ?? null);
    if (iso) candidates.push({ iso, offset });
  }

  if (candidates.length > 0) {
    // Prefer the mention with an explicit GMT offset (e.g. the Zoom
    // "Date/Time:" line) over one with only an abbreviation, over one with no
    // timezone at all — first occurrence wins within each tier.
    const preferred =
      candidates.find((c) => c.offset?.explicit) ??
      candidates.find((c) => c.offset !== null) ??
      candidates[0];
    return preferred.iso;
  }

  const dateOnly = DATE_ONLY_RE.exec(text);
  if (dateOnly) {
    const monthIndex = MONTH_INDEX[dateOnly[1].slice(0, 3).toLowerCase()];
    const day = Number.parseInt(dateOnly[2], 10);
    const year = Number.parseInt(dateOnly[3], 10);
    if (monthIndex !== undefined) {
      const iso = buildIso(year, monthIndex, day, 0, 0, null);
      if (iso) return iso;
    }
  }

  return null;
}

export function resolveRoleTitle(input: {
  positionTitle?: string | null;
  subject?: string | null;
}): string | null {
  const fromField = input.positionTitle?.trim();
  if (fromField && fromField.toLowerCase() !== 'unknown role') {
    return fromField;
  }

  const subject = input.subject?.trim() ?? '';
  if (!subject) return fromField ?? null;

  return (
    extractRoleFromInterviewSubject(subject) ??
    extractRoleFromAcknowledgementSubject(subject) ??
    fromField ??
    null
  );
}
