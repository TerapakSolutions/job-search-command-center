/** @jest-environment node */
import {
  extractEmployerFromSubject,
  extractEmployerFromAtsSender,
  extractInterviewDatetime,
  extractRoleFromInterviewSubject,
  extractRoleFromAcknowledgementSubject,
  extractRoleFromApplicationBody,
  inferEmployerFromSenderEmail,
  isAtsPlatformCompany,
  isAtsSenderEmail,
  isInterviewConfirmationText,
  resolveEmployerCompany,
  resolveRoleTitle,
} from './emailContentExtraction.js';

describe('emailContentExtraction', () => {
  it('detects ATS platforms and senders', () => {
    expect(isAtsPlatformCompany('Workday')).toBe(true);
    expect(isAtsPlatformCompany('Lumenfield')).toBe(false);
    expect(isAtsSenderEmail('noreply@myworkday.com')).toBe(true);
    expect(isAtsSenderEmail('jquillby@lumenfield.example')).toBe(false);
  });

  it('extracts Lumenfield employer and role from interview confirmation subject', () => {
    const subject = 'Lumenfield | Interview Confirmation for Engineering Manager';
    expect(extractEmployerFromSubject(subject)).toBe('Lumenfield');
    expect(extractRoleFromInterviewSubject(subject)).toBe('Engineering Manager');
    expect(isInterviewConfirmationText(subject)).toBe(true);
  });

  it('extracts employer from "applying to {Company}" application-confirmation subjects', () => {
    expect(extractEmployerFromSubject('Thank you for applying to Torvane')).toBe('Torvane');
    expect(
      extractEmployerFromSubject('Thanks for applying to Acme Corp - Software Engineer'),
    ).toBe('Acme Corp');
    expect(
      extractEmployerFromSubject('Your application to Quillfern for the Backend Engineer role'),
    ).toBe('Quillfern');
    // "for" introduces a role, not a company — must not capture it
    expect(extractEmployerFromSubject('Your application has been received')).toBeNull();
    // ATS platform name is not a real employer
    expect(extractEmployerFromSubject('Thank you for applying to Ashby')).toBeNull();
  });

  it('takes the company after "at" in "Your application to {Role} at {Company}"', () => {
    expect(
      extractEmployerFromSubject(
        'Your application to Engineering Manager, Search & AI Platform at Acme Corp',
      ),
    ).toBe('Acme Corp');
    expect(
      extractEmployerFromSubject('Fw: Your application to Senior Engineer at Globex'),
    ).toBe('Globex');
    // a role that itself contains "at": the company follows the LAST "at"
    expect(
      extractEmployerFromSubject('Your application to Head of AI at Scale at Acme'),
    ).toBe('Acme');
    // the connector itself is "at": the company follows it directly
    expect(extractEmployerFromSubject('Thanks for applying at Initech')).toBe('Initech');
  });

  it('resolves the company, not the role, for a forwarded "{Role} at {Company}" rejection', () => {
    const subject = 'Your application to Engineering Manager, Search & AI Platform at Acme Corp';
    expect(
      resolveEmployerCompany({
        companyName: 'Acme Corp',
        originalCompany: extractEmployerFromSubject(subject),
        subject: `Fw: ${subject}`,
        senderEmail: 'no-reply@appreview.gem.com',
      }),
    ).toBe('Acme Corp');
  });

  it('resolves Torvane over the ATS sender for an application confirmation', () => {
    expect(
      resolveEmployerCompany({
        companyName: null,
        originalCompany: null,
        subject: 'Thank you for applying to Torvane',
        senderEmail: 'no-reply@ashbyhq.com',
      }),
    ).toBe('Torvane');
  });

  it('extracts the tenant employer from Workday ATS senders', () => {
    expect(extractEmployerFromAtsSender('brightwell@myworkday.com')).toBe('Brightwell');
    expect(extractEmployerFromAtsSender('acme@workday.com')).toBe('Acme');
    // generic local-parts are not an employer
    expect(extractEmployerFromAtsSender('noreply@myworkday.com')).toBeNull();
    // non-Workday senders are unaffected
    expect(extractEmployerFromAtsSender('recruiter@lumenfield.example')).toBeNull();
  });

  it('resolves Brightwell from a Workday sender when the subject has no company', () => {
    expect(
      resolveEmployerCompany({
        companyName: 'Workday',
        originalCompany: null,
        subject: 'Thank You for Your Application!',
        senderEmail: 'brightwell@myworkday.com',
      }),
    ).toBe('Brightwell');
  });

  it('resolves employer from subject before ATS platform names', () => {
    expect(
      resolveEmployerCompany({
        companyName: 'Workday',
        originalCompany: 'Workday',
        subject: 'Lumenfield | Interview Confirmation for Engineering Manager',
        senderEmail: 'noreply@myworkday.com',
      }),
    ).toBe('Lumenfield');
  });

  it('falls back to recruiter sender domain when subject lacks employer', () => {
    expect(inferEmployerFromSenderEmail('jquillby@lumenfield.example')).toBe('Lumenfield');
    expect(
      resolveEmployerCompany({
        companyName: 'Workday',
        senderEmail: 'jquillby@lumenfield.example',
      }),
    ).toBe('Lumenfield');
  });

  it('extracts interview datetime from confirmation body', () => {
    const datetime = extractInterviewDatetime(
      'Your interview is confirmed for July 5, 2026 at 2:00 PM PT.',
    );
    expect(datetime).toMatch(/^2026-07-05/);
  });

  // Outlook confirmation body captured from real mail, names replaced (forward-stripped, as the parser
  // receives it). Contains both the inline weekday-prefixed phrasing and the
  // labeled Date/Time: line. Shape kept verbatim from the production email row.
  const REAL_LUMENFIELD_BODY = [
    'Hi Jordan,',
    '',
    'Thank you for sharing your availability for the Engineering Manager position at Lumenfield. Your interview is now confirmed for Tuesday July 7, 6:00pm EST - 3:00pm PST with Theo Marsh SVP of Engineering',
    '',
    'Please use the Zoom link below to join the meeting:',
    '',
    'Date/Time: Jul 7, 2026 6:00pm-7:00pm (GMT-04:00) Eastern Time (US & Canada)',
    'Interviewers: Theo Marsh',
  ].join('\n');

  it('extracts datetime from the captured Outlook confirmation body', () => {
    expect(extractInterviewDatetime(REAL_LUMENFIELD_BODY)).toMatch(/^2026-07-07/);
  });

  it('parses inline weekday-prefixed phrasing ("confirmed for Tuesday July 7, ... 6:00pm EST")', () => {
    // Year is inferred from elsewhere in the email (the labeled line here).
    const text =
      'Your interview is now confirmed for Tuesday July 7, 6:00pm EST - 3:00pm PST.\nDate/Time: Jul 7, 2026 6:00pm Eastern Time';
    expect(extractInterviewDatetime(text)).toMatch(/^2026-07-07/);
  });

  it('parses a weekday-prefixed phrase with an explicit year', () => {
    expect(
      extractInterviewDatetime(
        'Your interview is confirmed for Tuesday July 7, 2026 at 6:00pm EST',
      ),
    ).toMatch(/^2026-07-07/);
  });

  it('parses labeled "Date/Time:" line phrasing', () => {
    expect(
      extractInterviewDatetime(
        'Date/Time: Jul 7, 2026 6:00pm-7:00pm (GMT-04:00) Eastern Time (US & Canada)',
      ),
    ).toMatch(/^2026-07-07/);
  });

  it('returns null when no interview date/time is present', () => {
    expect(
      extractInterviewDatetime("Let's find some time next week to chat."),
    ).toBeNull();
  });

  // Timezone resolution: the stored value must be the TRUE instant when the
  // email declares its timezone, so local rendering (toLocaleString) shows the
  // correct time everywhere (6:00 PM ET == 3:00 PM PT == 22:00Z).
  it('converts an explicit GMT offset to the true instant', () => {
    expect(
      extractInterviewDatetime(
        'Date/Time: Jul 7, 2026 6:00pm-7:00pm (GMT-04:00) Eastern Time (US & Canada)',
      ),
    ).toBe('2026-07-07T22:00:00.000Z');
  });

  it('prefers the explicit GMT offset over an inline abbreviation elsewhere in the email', () => {
    // The real body says "6:00pm EST" inline (sloppy recruiter shorthand for
    // Eastern in July) but the Zoom Date/Time line carries the authoritative
    // GMT-04:00 offset — that one must win.
    expect(extractInterviewDatetime(REAL_LUMENFIELD_BODY)).toBe(
      '2026-07-07T22:00:00.000Z',
    );
  });

  it('converts a bare timezone abbreviation using its literal fixed offset', () => {
    expect(
      extractInterviewDatetime(
        'Your interview is confirmed for Tuesday July 7, 2026 at 6:00pm EST',
      ),
    ).toBe('2026-07-07T23:00:00.000Z'); // EST is literally UTC-5
  });

  it('keeps wall-clock-as-UTC behavior when no timezone is present', () => {
    expect(
      extractInterviewDatetime('Your interview is confirmed for July 5, 2026 at 2:00 PM.'),
    ).toBe('2026-07-05T14:00:00.000Z');
  });

  it('extracts role from acknowledgement subjects and strips the requisition ID', () => {
    expect(
      extractRoleFromAcknowledgementSubject(
        'Job Application Acknowledgement - Director, Generative AI & Intelligent Automation, J0526-0580',
      ),
    ).toBe('Director, Generative AI & Intelligent Automation');
    expect(
      extractRoleFromAcknowledgementSubject('Application received - Senior Data Engineer, REQ-12345'),
    ).toBe('Senior Data Engineer');
    // no role present in the subject -> null (not a wrong guess)
    expect(extractRoleFromAcknowledgementSubject('Thanks for applying to Roadwise')).toBeNull();
    // never eats a plain trailing word that isn't an ID
    expect(
      extractRoleFromAcknowledgementSubject('Acknowledgement - Staff Software Engineer'),
    ).toBe('Staff Software Engineer');
  });

  it('resolveRoleTitle falls back to the acknowledgement subject when no positionTitle', () => {
    expect(
      resolveRoleTitle({
        positionTitle: null,
        subject: 'Job Application Acknowledgement - Director, Generative AI & Intelligent Automation, J0526-0580',
      }),
    ).toBe('Director, Generative AI & Intelligent Automation');
  });

  it('resolves role title from interview subject', () => {
    expect(
      resolveRoleTitle({
        positionTitle: null,
        subject: 'Lumenfield | Interview Confirmation for Engineering Manager',
      }),
    ).toBe('Engineering Manager');
  });
});

describe('extractRoleFromApplicationBody', () => {
  it('reads the role from an Ashby-style confirmation body', () => {
    expect(
      extractRoleFromApplicationBody(
        "Hi Alex,\n\nWe've received your application for the Senior Engineering Manager, Platform Engineering role at Acme! Thank you for taking the time to apply.",
      ),
    ).toBe('Senior Engineering Manager, Platform Engineering');
  });

  it('reads "position" phrasing', () => {
    expect(
      extractRoleFromApplicationBody(
        'Thank you for your application for the Data Analyst position.',
      ),
    ).toBe('Data Analyst');
  });

  it('returns null when no role is named', () => {
    expect(
      extractRoleFromApplicationBody('Thanks for applying! We will be in touch.'),
    ).toBeNull();
  });

  // Shapes of real confirmations the rule fallback left as "Unknown role"
  // when the LLM call timed out (names replaced).
  it('reads "apply for the {Role} role here at {Company}"', () => {
    expect(
      extractRoleFromApplicationBody(
        'Hi Alex,\n\nThank you for taking the time to apply for the Director, Widget Engineering role here at Globex! Our Talent team will review your application and reach out directly if there\u2019s a fit for this role.',
      ),
    ).toBe('Director, Widget Engineering');
  });

  it('reads "apply for the {Role} position"', () => {
    expect(
      extractRoleFromApplicationBody(
        'Thank you so much for taking the time to apply for the Senior Engineering Manager position! We will reach out if your experience is a strong match for this role.',
      ),
    ).toBe('Senior Engineering Manager');
  });

  it('reads "interest in the {Role} position"', () => {
    expect(
      extractRoleFromApplicationBody(
        'Alex, Thank you for your interest in the Senior Manager, Software Engineering position at Globex. If your qualifications align with the requirements of the role, we may be contacting you.',
      ),
    ).toBe('Senior Manager, Software Engineering');
  });

  it('reads "application for the position of {Role}"', () => {
    expect(
      extractRoleFromApplicationBody(
        'Dear Alex, Thank you for submitting your application for the position of Head of Widget Engineering (Remote). We will be in touch.',
      ),
    ).toBe('Head of Widget Engineering (Remote)');
  });

  it('keeps titles that contain "Application" or an abbreviation', () => {
    expect(
      extractRoleFromApplicationBody(
        'Thank you for applying for the Sr. Application Security Engineer role at Globex.',
      ),
    ).toBe('Sr. Application Security Engineer');
    expect(
      extractRoleFromApplicationBody(
        'Thanks for taking the time to apply for the Assoc. Director, Engineering role.',
      ),
    ).toBe('Assoc. Director, Engineering');
  });

  it('ends "position of {Role}" at a line break or an unfinished sentence', () => {
    expect(
      extractRoleFromApplicationBody(
        'Thank you for your application for the position of Data Scientist\n\nOur recruiting team will review it.',
      ),
    ).toBe('Data Scientist');
    expect(
      extractRoleFromApplicationBody(
        'Your application for the position of Product Designer\nBest regards,\nThe Globex Team',
      ),
    ).toBe('Product Designer');
    // No way to tell where the title ends: no title is safer than a wrong one.
    expect(
      extractRoleFromApplicationBody(
        'Your application for the position of Software Engineer I We will be in touch',
      ),
    ).toBeNull();
  });

  it('leaves a requisition ID out of the title', () => {
    expect(
      extractRoleFromApplicationBody(
        'Thank you for your interest in the Sr. Manager, Engineering (ID: 20261616) position.',
      ),
    ).toBeNull();
    expect(
      extractRoleFromApplicationBody(
        'Thank you for your application for the position of Sr. Manager, Engineering (ID: 20261616).',
      ),
    ).toBe('Sr. Manager, Engineering');
  });

  it('stops "position of {Role}" at the end of the title', () => {
    expect(
      extractRoleFromApplicationBody(
        'Your application for the position of Engineer at Globex has been received',
      ),
    ).toBe('Engineer');
    expect(
      extractRoleFromApplicationBody(
        'Thank you for your application for the position of Sr. Engineer. Next steps will follow.',
      ),
    ).toBe('Sr. Engineer');
  });

  it('returns null for confirmations that mention a role without naming it', () => {
    for (const body of [
      "We're excited that you've chosen to apply for a role with us!",
      'Thank you for submitting your application for a position at Globex.',
      'If your application is a match for our needs for this position (or others), we will be in touch.',
      'If your application seems like a good fit for the position, we will contact you soon.',
      'Thank you for your interest in the position. We will review your application for the role shortly.',
    ]) {
      expect(extractRoleFromApplicationBody(body)).toBeNull();
    }
  });

  // This reader also runs on rejections and recruiter mail: an ordinary
  // sentence must never be saved as a job title.
  it('returns null for ordinary sentences that are not a title', () => {
    for (const body of [
      'If you are interested in the opportunity, I would love to tell you more about the role.',
      'Thanks for your interest in the company and the open position.',
      'We appreciate your interest in the exciting role at Globex.',
      'Please feel free to apply for the right role in the future.',
      'We encourage you to apply for the next position that matches your skills.',
      'Thank you for your interest in the Globex Careers site and the Senior Designer role.',
      'Thank you for your interest in the job. We will be in touch about the role.',
      'Thank you for your interest in the Company. We will review your fit for the role.',
      'You are welcome to apply for the same role again next year.',
      'Thank you for applying for the Globex position. Unfortunately we have moved on.',
      'We appreciate your interest in the Remote role.',
      'Thank you for your interest in the Globex Engineering Team and the Senior Designer role.',
    ]) {
      expect(extractRoleFromApplicationBody(body)).toBeNull();
    }
  });

  it('ignores an implausibly long capture', () => {
    expect(
      extractRoleFromApplicationBody(
        `your application for the ${'very '.repeat(30)}long role`,
      ),
    ).toBeNull();
  });
});
