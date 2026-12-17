/** @jest-environment node */
import { classifyInboundEmailWithRules } from './emailClassificationEngine.js';
import {
  classificationInputFromEmail,
  parseForwardedEmail,
} from './emailForwardedParser.js';

describe('parseForwardedEmail', () => {
  it('extracts original sender from Gmail-style forwarded block', () => {
    const textBody = `Hi,

See below.

---------- Forwarded message ---------
From: Workday Notifications <noreply@myworkday.com>
Date: Mon, Jul 1, 2026 at 9:00 AM
Subject: Thank You for Your Application!
To: jordan@seeker.example

Thank you for your application to Software Engineer at TnG.`;

    const result = parseForwardedEmail(
      'Fwd: Thank You for Your Application!',
      'jordan@seeker.example',
      textBody,
    );

    expect(result.isForwarded).toBe(true);
    expect(result.originalSenderEmail).toBe('noreply@myworkday.com');
    expect(result.originalSubject).toBe('Thank You for Your Application!');
    expect(result.originalBody).toContain('Thank you for your application');
    expect(result.originalCompany).toBeNull();
  });

  it('extracts Outlook-style forwarded headers', () => {
    const textBody = `From: NORTHWIRE Careers <careers@northwire.example>
Sent: Monday, July 1, 2026 10:15 AM
To: jordan@seeker.example
Subject: Application received

We received your application.`;

    const result = parseForwardedEmail(
      'FW: Application received',
      'jordan@seeker.example',
      textBody,
    );

    expect(result.isForwarded).toBe(true);
    expect(result.originalSenderEmail).toBe('careers@northwire.example');
    expect(result.originalSubject).toBe('Application received');
  });

  it('extracts Lumenfield interview confirmation from forwarded block', () => {
    const textBody = `---------- Forwarded message ---------
From: John Quillby <jquillby@lumenfield.example>
Date: Mon, Jul 1, 2026 at 2:00 PM
Subject: Lumenfield | Interview Confirmation for Engineering Manager
To: seeker@example.com

Your interview with Lumenfield for the Engineering Manager position is confirmed for July 5, 2026 at 2:00 PM PT.`;

    const result = parseForwardedEmail(
      'Fwd: Lumenfield | Interview Confirmation for Engineering Manager',
      'jordan@seeker.example',
      textBody,
    );

    expect(result.isForwarded).toBe(true);
    expect(result.originalSenderEmail).toBe('jquillby@lumenfield.example');
    expect(result.originalSenderName).toBe('John Quillby');
    expect(result.originalSubject).toBe(
      'Lumenfield | Interview Confirmation for Engineering Manager',
    );
    expect(result.originalCompany).toBe('Lumenfield');
    expect(result.originalBody).toContain('confirmed for July 5, 2026');
  });
});

describe('classificationInputFromEmail', () => {
  it('uses original body and sender for forwarded application confirmations', () => {
    const textBody = `---------- Forwarded message ---------
From: Wrenfold Health <no-reply@wrenfoldhealth.example>
Date: Tue, Jul 1, 2026 at 8:00 AM
Subject: Confirming your application
To: jordan@seeker.example

Confirming your application for Product Manager.`;

    const input = classificationInputFromEmail({
      subject: 'Fwd: Confirming your application',
      fromEmail: 'jordan@seeker.example',
      textBody,
    });

    expect(input.fromEmail).toBe('no-reply@wrenfoldhealth.example');
    expect(input.subject).toBe('Confirming your application');
    expect(input.textBody).toContain('Confirming your application');
  });
});

describe('classifyInboundEmailWithRules forwarded confirmations', () => {
  it('classifies Thank You for Your Application as Application Confirmation', () => {
    const result = classifyInboundEmailWithRules({
      subject: 'Thank You for Your Application!',
      fromEmail: 'noreply@myworkday.com',
      textBody: 'Thank you for your application to the role at TnG.',
    });

    expect(result.classification).toBe('Application Confirmation');
    expect(result.classification).not.toBe('Recruiter Outreach');
  });

  it('classifies forwarded confirmation using original body', () => {
    const textBody = `---------- Forwarded message ---------
From: Greenhouse <noreply@greenhouse.io>
Subject: Application confirmation
To: jordan@seeker.example

Greenhouse application received for Staff Engineer.`;

    const classified = classificationInputFromEmail({
      subject: 'Fwd: Application confirmation',
      fromEmail: 'jordan@seeker.example',
      textBody,
    });

    const result = classifyInboundEmailWithRules({
      subject: classified.subject,
      fromEmail: classified.fromEmail,
      textBody: classified.textBody,
    });

    expect(result.classification).toBe('Application Confirmation');
  });

  it('unwraps a double-forwarded QXT/Njoyn acknowledgement to sender, company, and class', () => {
    const textBody = `________________________________
From: Jordan Avery <jordan@seeker.example>
Sent: Monday, July 6, 2026 12:22 PM
To: jobinfo@jobs.terapak.com
Subject: Fw: Job Application Acknowledgement - Director, Generative AI

________________________________
From: Njoyn Helpdesk <helpdesk@njoyn.com> on behalf of QXT <help.candidate@njoyn.com>
Sent: Monday, July 6, 2026 12:21 PM
To: Jordan Avery <jordan@seeker.example>
Subject: Job Application Acknowledgement - Director, Generative AI

Dear Jordan Avery
Thank you for your interest in a career with QXT. We are pleased to confirm the receipt of your resume.`;

    // Parser: skip the outer forwarder (you), resolve the "on behalf of" employer.
    const meta = parseForwardedEmail(
      'Fw: Job Application Acknowledgement',
      'jordan@seeker.example',
      textBody,
    );
    expect(meta.originalSenderEmail).toBe('help.candidate@njoyn.com');
    expect(meta.originalCompany).toBe('QXT');

    // End-to-end: unwrapped content classifies as a confirmation, company QXT.
    const classified = classificationInputFromEmail({
      subject: 'Fw: Job Application Acknowledgement - Director, Generative AI',
      fromEmail: 'jordan@seeker.example',
      textBody,
    });
    const result = classifyInboundEmailWithRules({
      subject: classified.subject,
      fromEmail: classified.fromEmail,
      textBody: classified.textBody,
    });
    expect(result.classification).toBe('Application Confirmation');
    expect(result.companyName).toBe('QXT');
  });

  it('classifies forwarded Lumenfield interview confirmation using original sender and body', () => {
    const textBody = `---------- Forwarded message ---------
From: John Quillby <jquillby@lumenfield.example>
Date: Mon, Jul 1, 2026 at 2:00 PM
Subject: Lumenfield | Interview Confirmation for Engineering Manager
To: seeker@example.com

Your interview with Lumenfield for the Engineering Manager position is confirmed for July 5, 2026 at 2:00 PM PT.`;

    const classified = classificationInputFromEmail({
      subject: 'Fwd: Lumenfield | Interview Confirmation for Engineering Manager',
      fromEmail: 'jordan@seeker.example',
      textBody,
    });

    const result = classifyInboundEmailWithRules({
      subject: classified.subject,
      fromEmail: classified.fromEmail,
      textBody: classified.textBody,
    });

    expect(result.classification).toBe('Scheduling');
    expect(result.companyName).toBe('Lumenfield');
    expect(result.positionTitle).toBe('Engineering Manager');
    expect(result.interviewDatetime).toMatch(/^2026-07-05/);
  });
});

describe('parseForwardedEmail: Apple Mail dates', () => {
  // Apple Mail writes "October 21, 2026 at 8:20:08 AM PDT"; JS Date rejects
  // the " at ", so every Apple Mail forward lost its original sent date and
  // applications were dated the day they were forwarded (prod, 2026-10-26).
  it.each([
    ['October 21, 2026 at 8:20:08 AM PDT', '2026-10-21T15:20:08.000Z'],
    ['July 13, 2026 at 7:30:26 AM EDT', '2026-07-13T11:30:26.000Z'],
    ['Oct 3, 2026 at 7:05 PM PST', '2026-10-04T03:05:00.000Z'],
  ])('reads %s', (dateLine, expected) => {
    const body = `Begin forwarded message:\n\nFrom: Acme <jobs@acme.com>\nSubject: Thanks for applying\nDate: ${dateLine}\nTo: seeker@example.com\n\nThanks!`;
    expect(
      parseForwardedEmail('Fwd: Thanks for applying', 'seeker@example.com', body)
        .originalSentAt,
    ).toBe(expected);
  });

  it('still reads Gmail-style dates', () => {
    const body = `---------- Forwarded message ---------\nFrom: Acme <jobs@acme.com>\nDate: Mon, Jul 1, 2026 at 2:00 PM\nSubject: Hi\nTo: seeker@example.com\n\nHi`;
    expect(
      parseForwardedEmail('Fwd: Hi', 'seeker@example.com', body).originalSentAt,
    ).toMatch(/^2026-07-01T/);
  });
});
