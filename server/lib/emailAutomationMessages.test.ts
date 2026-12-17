/** @jest-environment node */
import {
  contactApplicationLabel,
  hasIdentifiedCompanyAndRole,
  isLikelyDomainCompany,
  isMeaningfulContactNextAction,
  isUnknownRole,
  resolveContactCompany,
} from './emailAutomationMessages.js';

describe('emailAutomationMessages helpers', () => {
  it('detects unknown roles and domain-only companies', () => {
    expect(isUnknownRole('Unknown role')).toBe(true);
    expect(isUnknownRole('Engineer')).toBe(false);
    expect(isLikelyDomainCompany('terapak.com')).toBe(true);
    expect(isLikelyDomainCompany('TnG')).toBe(false);
  });

  it('requires identified company and role for auto application creation', () => {
    expect(
      hasIdentifiedCompanyAndRole({
        companyName: 'TnG',
        positionTitle: 'Engineer',
      }),
    ).toBe(true);
    expect(
      hasIdentifiedCompanyAndRole({
        companyName: 'terapak.com',
        positionTitle: 'Unknown role',
      }),
    ).toBe(false);
  });

  it('filters passive confirmation contact next actions', () => {
    expect(isMeaningfulContactNextAction('No action needed — application received')).toBe(
      false,
    );
    expect(
      isMeaningfulContactNextAction('Wait response, but gut says something changed'),
    ).toBe(false);
    expect(isMeaningfulContactNextAction('Send follow-up Thursday')).toBe(true);
  });

  it('builds contact labels without domain-only company names', () => {
    expect(
      resolveContactCompany({
        contactCompany: 'terapak.com',
        applicationCompany: 'TnG',
      }),
    ).toBe('TnG');
    expect(
      contactApplicationLabel({
        applicationId: null,
        company: 'terapak.com',
        source: 'email',
      }),
    ).toBe('Recruiter contact only');
  });

  it('shows role-not-identified when company is known but role is unknown', () => {
    expect(
      contactApplicationLabel({
        applicationId: 'app-1',
        company: 'TnG',
        roleTitle: 'Unknown role',
      }),
    ).toBe('TnG — Role not identified');
    expect(
      contactApplicationLabel({
        applicationId: 'app-1',
        company: 'terapak.com',
        roleTitle: 'Unknown role',
      }),
    ).toBe('Application not identified yet');
  });
});
