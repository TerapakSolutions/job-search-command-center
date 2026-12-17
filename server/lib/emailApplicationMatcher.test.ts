/** @jest-environment node */
import { createTestDb, seedApplication, seedTestUser } from './testDb.js';
import { contacts } from '../db/schema.js';
import { createId, nowIso } from './id.js';
import {
  findDuplicateApplication,
  matchEmailToApplications,
} from './emailApplicationMatcher.js';

describe('emailApplicationMatcher', () => {
  it('matches by sender email linked to contact', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-1',
      company: 'Acme Corp',
      roleTitle: 'Software Engineer',
    });

    const ts = nowIso();
    db.insert(contacts)
      .values({
        id: createId(),
        userId,
        applicationId: 'app-1',
        name: 'Jane Recruiter',
        email: 'jane@acme.com',
        linkedIn: '',
        messageNotes: '',
        nextAction: '',
        createdAt: ts,
        updatedAt: ts,
      })
      .run();

    const result = matchEmailToApplications(db, userId, {
      fromEmail: 'jane@acme.com',
      companyName: 'Acme Corp',
      positionTitle: 'Software Engineer',
      recruiterName: 'Jane Recruiter',
    });

    expect(result.matches).toHaveLength(1);
    expect(result.matches[0].applicationId).toBe('app-1');
    expect(result.matches[0].confidence).toBeGreaterThanOrEqual(70);
    expect(result.bestMatch?.applicationId).toBe('app-1');
    expect(result.requiresManualSelection).toBe(false);
  });

  it('requires manual selection when top matches are close', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-1',
      company: 'Acme Corp',
      roleTitle: 'Software Engineer',
    });
    seedApplication(db, userId, {
      id: 'app-2',
      company: 'Acme Corporation',
      roleTitle: 'Senior Software Engineer',
    });

    const result = matchEmailToApplications(db, userId, {
      fromEmail: 'unknown@other.com',
      companyName: 'Acme Corp',
      positionTitle: 'Software Engineer',
      recruiterName: null,
    });

    expect(result.matches.length).toBeGreaterThanOrEqual(2);
    expect(result.requiresManualSelection).toBe(true);
    expect(result.bestMatch).toBeNull();
  });

  it('detects duplicate applications by company and role', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-dup',
      company: 'Beta Inc',
      roleTitle: 'Product Manager',
    });

    const duplicateId = findDuplicateApplication(
      db,
      userId,
      'Beta Inc',
      'Product Manager',
    );
    expect(duplicateId).toBe('app-dup');
  });

  it('does not treat a different known role at the same company as a duplicate', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-em-platform',
      company: 'Acme',
      roleTitle: 'Senior Engineering Manager, Platform Engineering',
    });

    expect(
      findDuplicateApplication(db, userId, 'Acme', 'Director of Engineering, Data'),
    ).toBeNull();
    expect(
      findDuplicateApplication(
        db,
        userId,
        'Acme',
        'Senior Engineering Manager, Developer Tooling',
      ),
    ).toBeNull();
  });

  it('still treats an unknown-role email at the same company as a duplicate', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-acme',
      company: 'Acme',
      roleTitle: 'Senior Engineering Manager, Platform Engineering',
    });

    expect(findDuplicateApplication(db, userId, 'Acme', null)).toBe('app-acme');
    expect(findDuplicateApplication(db, userId, 'Acme', 'Unknown role')).toBe('app-acme');
  });

  it('returns no matches for unrelated emails', () => {
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      company: 'Totally Different Co',
      roleTitle: 'Designer',
    });

    const result = matchEmailToApplications(db, userId, {
      fromEmail: 'hr@unknown.com',
      companyName: 'Unknown LLC',
      positionTitle: 'Analyst',
      recruiterName: null,
    });

    expect(result.matches).toHaveLength(0);
    expect(result.bestMatch).toBeNull();
  });

  it('does not accept a single low-confidence candidate as bestMatch just because it is the only one (issue #14, real production shape)', () => {
    // Reproduces the real terapak.com mismatch: an unrelated application has a
    // contact whose email happens to match the sender (score +40 from the
    // contact link alone), but the email's actual company/role ("Lumenfield" /
    // "Engineering Manager") share nothing with the application's
    // ("terapak.com" / "Unknown role") -- both contribute a 0 company/role
    // score. Before the fix, being the ONLY candidate with any score exempted
    // it from MATCH_CONFIDENCE_THRESHOLD entirely.
    const db = createTestDb();
    const userId = seedTestUser(db);
    seedApplication(db, userId, {
      id: 'app-terapak',
      company: 'terapak.com',
      roleTitle: 'Unknown role',
    });

    const ts = nowIso();
    db.insert(contacts)
      .values({
        id: createId(),
        userId,
        applicationId: 'app-terapak',
        name: 'Jon Quillby',
        email: 'jquillby@lumenfield.example',
        linkedIn: '',
        messageNotes: '',
        nextAction: '',
        createdAt: ts,
        updatedAt: ts,
      })
      .run();

    const result = matchEmailToApplications(db, userId, {
      fromEmail: 'jquillby@lumenfield.example',
      companyName: 'Lumenfield',
      positionTitle: 'Engineering Manager',
      recruiterName: 'Jon Quillby',
    });

    // The contact-email match still surfaces the app as a low-score candidate...
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0].applicationId).toBe('app-terapak');
    expect(result.matches[0].confidence).toBeLessThan(70);
    // ...but it must NOT be accepted as a confident match.
    expect(result.bestMatch).toBeNull();
  });

  describe('shared senders and other companies', () => {
    function addContact(
      db: ReturnType<typeof createTestDb>,
      userId: string,
      applicationId: string,
      name: string,
      email: string,
    ) {
      const ts = nowIso();
      db.insert(contacts)
        .values({
          id: createId(),
          userId,
          applicationId,
          name,
          email,
          linkedIn: '',
          messageNotes: '',
          nextAction: '',
          createdAt: ts,
          updatedAt: ts,
        })
        .run();
    }

    it('an ATS no-reply address saved on other companies\' applications matches none of them', () => {
      // Each application has the ATS address saved as a contact; before, each
      // scored the same and the email needed a manual pick.
      const db = createTestDb();
      const userId = seedTestUser(db);
      for (const [id, company] of [
        ['app-globex', 'Globex'],
        ['app-umbrella', 'Umbrella'],
        ['app-hooli', 'Hooli'],
      ]) {
        seedApplication(db, userId, { id, company, roleTitle: 'Engineering Manager' });
        addContact(db, userId, id, 'no-reply@ats.example', 'no-reply@ats.example');
      }

      const result = matchEmailToApplications(db, userId, {
        inboundEmailId: 'email-1',
        fromEmail: 'no-reply@ats.example',
        companyName: 'Initech',
        positionTitle: null,
        recruiterName: 'no-reply@ats.example',
        classification: 'Application Confirmation',
      });

      expect(result.matches).toHaveLength(0);
      expect(result.requiresManualSelection).toBe(false);
      expect(result.bestMatch).toBeNull();
    });

    it('a no-reply sender adds nothing even at the right company', () => {
      const db = createTestDb();
      const userId = seedTestUser(db);
      seedApplication(db, userId, { id: 'app-acme', company: 'Acme', roleTitle: 'Engineering Manager' });
      addContact(db, userId, 'app-acme', 'Acme Recruiting Team', 'no-reply@ats.example');

      const result = matchEmailToApplications(db, userId, {
        inboundEmailId: 'email-1',
        fromEmail: 'no-reply@ats.example',
        companyName: 'Acme',
        positionTitle: 'Engineering Manager',
        recruiterName: null,
      });

      expect(result.matches[0].matchReasons.some((r) => r.startsWith('Sender email'))).toBe(false);
      // Company and role alone still make a confident match.
      expect(result.bestMatch?.applicationId).toBe('app-acme');
    });

    it('another company\'s application with a similar role title is not a candidate', () => {
      // Before, both applications were candidates on role words alone.
      const db = createTestDb();
      const userId = seedTestUser(db);
      seedApplication(db, userId, { id: 'app-globex', company: 'Globex', roleTitle: 'Manager, Widget Engineering' });
      seedApplication(db, userId, { id: 'app-umbrella', company: 'Umbrella', roleTitle: 'Senior Widget Engineering Manager' });

      const result = matchEmailToApplications(db, userId, {
        inboundEmailId: 'email-1',
        fromEmail: 'no-reply@initech.example',
        companyName: 'Initech',
        positionTitle: 'Senior Manager, Widget Engineering',
        recruiterName: null,
        classification: 'Rejection',
      });

      expect(result.matches).toHaveLength(0);
      expect(result.requiresManualSelection).toBe(false);
    });

    it('a person\'s own address still links an agency email to the client\'s application', () => {
      const db = createTestDb();
      const userId = seedTestUser(db);
      seedApplication(db, userId, { id: 'app-client', company: 'Globex', roleTitle: 'Widget Solutions Architect' });
      addContact(db, userId, 'app-client', 'Pat Recruiter', 'recruiter@agency.example');

      const result = matchEmailToApplications(db, userId, {
        inboundEmailId: 'email-1',
        fromEmail: 'recruiter@agency.example',
        companyName: 'Agency Partners',
        positionTitle: 'Widget Solutions Architect',
        recruiterName: 'Pat Recruiter',
      });

      expect(result.bestMatch?.applicationId).toBe('app-client');
    });

    it('an agency recruiter saved on two clients\' applications still finds the one whose role fits', () => {
      // The role filter separates the clients.
      const db = createTestDb();
      const userId = seedTestUser(db);
      seedApplication(db, userId, { id: 'app-globex', company: 'Globex', roleTitle: 'Widget Solutions Architect' });
      seedApplication(db, userId, { id: 'app-umbrella', company: 'Umbrella', roleTitle: 'Director of Gadget Analytics' });
      addContact(db, userId, 'app-globex', 'Pat Recruiter', 'recruiter@agency.example');
      addContact(db, userId, 'app-umbrella', 'Pat Recruiter', 'recruiter@agency.example');

      const result = matchEmailToApplications(db, userId, {
        inboundEmailId: 'email-1',
        fromEmail: 'recruiter@agency.example',
        companyName: 'Agency Partners',
        positionTitle: 'Widget Solutions Architect',
        recruiterName: 'Pat Recruiter',
        classification: 'Rejection',
      });

      expect(result.matches.map((m) => m.applicationId)).toEqual(['app-globex']);
      // Found through her address, but it adds no score: the match is not
      // confident on its own.
      expect(result.matches[0].matchReasons.some((r) => r.startsWith('Sender email'))).toBe(false);
    });

    it('a recruiter name that is an address scores no contact', () => {
      const db = createTestDb();
      const userId = seedTestUser(db);
      seedApplication(db, userId, { id: 'app-acme', company: 'Acme', roleTitle: 'Engineering Manager' });
      addContact(db, userId, 'app-acme', 'alerts@acme-mail.example', 'alerts@acme-mail.example');

      const result = matchEmailToApplications(db, userId, {
        inboundEmailId: 'email-1',
        fromEmail: 'someone@else.example',
        companyName: 'Acme',
        positionTitle: 'Engineering Manager',
        recruiterName: 'alerts@acme-mail.example',
      });

      expect(result.matches[0].matchReasons.some((r) => r.startsWith('Recruiter name'))).toBe(false);
    });

    it('a booking whose recruiter is a no-reply address is not linked through a contact of that name', () => {
      // The booking fallback read the address as a two-word "full name".
      const db = createTestDb();
      const userId = seedTestUser(db);
      seedApplication(db, userId, { id: 'app-globex', company: 'Globex', roleTitle: 'Engineering Manager' });
      addContact(db, userId, 'app-globex', 'no-reply@ats.example', 'no-reply@ats.example');

      const result = matchEmailToApplications(db, userId, {
        inboundEmailId: 'email-1',
        fromEmail: 'no-reply@ats.example',
        companyName: 'Initech',
        positionTitle: null,
        recruiterName: 'no-reply@ats.example',
        classification: 'Scheduling',
        subject: 'Interview with Initech',
      });

      expect(result.bestMatch).toBeNull();
      expect(result.matches).toHaveLength(0);
    });

    it('recognises no-reply addresses with a prefix or underscore', () => {
      const db = createTestDb();
      const userId = seedTestUser(db);
      seedApplication(db, userId, { id: 'app-a', company: 'Globex', roleTitle: 'Engineering Manager' });
      addContact(db, userId, 'app-a', 'Globex Jobs', 'jobs-noreply@globex.example');

      const result = matchEmailToApplications(db, userId, {
        inboundEmailId: 'email-1',
        fromEmail: 'jobs-noreply@globex.example',
        companyName: 'Initech',
        positionTitle: 'Engineering Manager',
        recruiterName: null,
      });

      expect(result.matches).toHaveLength(0);
    });
  });
});
