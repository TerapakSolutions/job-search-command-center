/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AutomationDashboardPanel from './AutomationDashboardPanel';
import * as client from '../api/emailAutomationClient';

jest.mock('../api/emailAutomationClient');
jest.mock('../api/persistence', () => ({
  isDemoMode: () => false,
  getApiBaseUrl: () => '/api',
}));

describe('AutomationDashboardPanel pending approvals', () => {
  it('links each approval straight to its email', async () => {
    jest.mocked(client.fetchAutomationDashboard).mockResolvedValue({
      recentActions: [],
      attentionApplications: [],
      pendingApprovals: [
        {
          id: 'approval-1',
          inboundEmailId: 'email-42',
          approvalType: 'draft_reply',
          applicationId: null,
          proposedStatus: 'saved',
          currentStatus: null,
          confidence: 95,
          reason: 'requires_response',
          reasonCode: 'requires_response',
          reasonMessage: 'This email may require a reply before automation can continue.',
          suggestedAction: 'Confirm attendance for the meeting on November 13, 2026.',
          autoApprovalThreshold: 75,
          stopReason: '',
          candidateMatches: [],
          status: 'pending',
          createdAt: '2026-11-11T17:00:00.000Z',
          emailSubject: 'Fw: Confirmed: Initial Screening',
        },
      ],
    });

    render(
      <MemoryRouter>
        <AutomationDashboardPanel />
      </MemoryRouter>,
    );

    const link = await screen.findByRole('link', { name: /open email/i });
    expect(link.getAttribute('href')).toBe('/inbound-emails?email=email-42');
  });

  function approval(overrides: Record<string, unknown>) {
    return {
      id: 'approval-1',
      inboundEmailId: 'email-7',
      // Shape as the server sends it (see explainableApprovalEpic.test.ts):
      // reason holds the message, actionType says what approving does.
      approvalType: 'no_matching_application',
      actionType: 'create_application_suggestion',
      applicationId: null,
      proposedStatus: 'applied',
      currentStatus: null,
      confidence: 95,
      reason: 'No existing application matches this email.',
      reasonCode: 'no_application_match',
      reasonMessage: 'No existing application matches this email.',
      suggestedAction:
        'Identify the company and role from this confirmation before creating an application',
      autoApprovalThreshold: 75,
      stopReason: '',
      candidateMatches: [],
      status: 'pending',
      createdAt: '2026-12-03T19:39:00.000Z',
      emailSubject: 'Fw: Thanks for applying to Acme!',
      ...overrides,
    };
  }

  function renderWith(pendingApprovals: unknown[]) {
    jest.mocked(client.fetchAutomationDashboard).mockResolvedValue({
      recentActions: [],
      attentionApplications: [],
      pendingApprovals,
    } as never);
    render(
      <MemoryRouter>
        <AutomationDashboardPanel />
      </MemoryRouter>,
    );
  }

  it('a confirmation the app would not create on its own says what Approve does and names the email', async () => {
    renderWith([approval({})]);

    expect(await screen.findByText('Confirm new application')).toBeTruthy();
    expect(screen.getByText('Fw: Thanks for applying to Acme!').getAttribute('title')).toBe(
      'Fw: Thanks for applying to Acme!',
    );
    expect(screen.getByRole('button', { name: /create application/i })).toBeTruthy();
    expect(screen.getByText(/saved as\s+"Unknown role"/)).toBeTruthy();
    // The server's old instruction contradicted what Approve does.
    expect(screen.queryByText(/Identify the company and role/)).toBeNull();
  });

  it('a recruiter-outreach suggestion is worded the same way', async () => {
    renderWith([approval({ proposedStatus: 'saved' })]);

    expect(await screen.findByRole('button', { name: /create application/i })).toBeTruthy();
  });

  it('a contact suggestion with the same approval type keeps its own wording', async () => {
    renderWith([
      approval({
        actionType: 'create_contact',
        suggestedAction: 'Save the recruiter as a contact',
      }),
    ]);

    expect(await screen.findByText('No matching application')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^approve$/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /create application/i })).toBeNull();
    expect(screen.getByText(/Save the recruiter as a contact/)).toBeTruthy();
  });

  function approveResult(overrides: Record<string, unknown>) {
    return {
      success: false,
      actionType: 'create_application',
      confidence: 95,
      auditLogId: 'audit-1',
      changes: {},
      message: 'Duplicate application skipped: company must be identified',
      ...overrides,
    };
  }

  it('says why no application was created, on the card that was clicked', async () => {
    jest.mocked(client.approvePendingAutomation).mockResolvedValue(approveResult({}));
    renderWith([approval({}), approval({ id: 'approval-2', emailSubject: 'Another email' })]);

    const buttons = await screen.findAllByRole('button', { name: /create application/i });
    fireEvent.click(buttons[0]);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/no application was created/i);
    expect(alert.textContent).toMatch(/couldn't identify the company/i);
    expect(alert.closest('li')?.textContent).toContain('Thanks for applying to Acme!');
    // Both cards are still there to act on.
    expect(screen.getAllByRole('button', { name: /create application/i })).toHaveLength(2);

    // A second failure doesn't replace the first card's message.
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
  });

  it('names the application it matched, without saying it is certainly the same job', async () => {
    jest
      .mocked(client.approvePendingAutomation)
      .mockResolvedValue(approveResult({
          changes: { duplicateApplicationId: 'app-1', duplicateOf: 'Globex / Unknown role' },
        }));
    renderWith([approval({})]);

    fireEvent.click(await screen.findByRole('button', { name: /create application/i }));

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /looks like one you already have \(Globex \/ Unknown role\)/,
    );
  });

  it('a created application shows no warning and reloads the list', async () => {
    jest
      .mocked(client.approvePendingAutomation)
      .mockResolvedValue(approveResult({ success: true, changes: { applicationId: 'app-1' } }));
    renderWith([approval({})]);
    const button = await screen.findByRole('button', { name: /create application/i });
    jest.mocked(client.fetchAutomationDashboard).mockResolvedValue({
      recentActions: [],
      attentionApplications: [],
      pendingApprovals: [],
    });

    fireEvent.click(button);

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /create application/i })).toBeNull(),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
