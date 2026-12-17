/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import InboundEmailsPage from './InboundEmailsPage';
import * as inboundEmailsClient from '../api/inboundEmailsClient';
import * as emailAutomationClient from '../api/emailAutomationClient';

jest.mock('../api/inboundEmailsClient');
// The page reads the user's applications for the "Linked application" picker.
const mockRefreshData = jest.fn().mockResolvedValue(undefined);
jest.mock('../store/useJobSearchStore', () => ({
  useJobSearchStore: (selector: (s: { applications: never[]; refreshData: () => Promise<void> }) => unknown) =>
    selector({ applications: [], refreshData: mockRefreshData }),
}));
jest.mock('../api/emailAutomationClient', () => ({
  fetchEmailAutomationAnalysis: jest.fn().mockResolvedValue({
    emailId: 'email-1',
    matches: {
      matches: [
        {
          applicationId: 'app-1',
          company: 'Acme Corp',
          roleTitle: 'Engineer',
          status: 'applied',
          confidence: 85,
          matchReasons: ['Company match'],
        },
      ],
      bestMatch: {
        applicationId: 'app-1',
        company: 'Acme Corp',
        roleTitle: 'Engineer',
        status: 'applied',
        confidence: 85,
        matchReasons: ['Company match'],
      },
      requiresManualSelection: false,
    },
    nextActions: [],
    pipelineProposal: null,
    canCreateApplication: false,
    duplicateApplicationId: null,
  }),
  runEmailAutomation: jest.fn(),
  createApplicationFromEmail: jest.fn(),
  approvePendingAutomation: jest.fn(),
  rejectPendingAutomation: jest.fn(),
  createContactFromEmail: jest.fn(),
  updatePipelineFromEmail: jest.fn(),
  draftReplyFromEmail: jest.fn(),
  markReplySent: jest.fn(),
}));
jest.mock('../api/persistence', () => ({
  isDemoMode: () => false,
  getApiBaseUrl: () => '/api',
}));

const mockFetchInboundEmails = jest.mocked(inboundEmailsClient.fetchInboundEmails);
const mockFetchInboundEmailById = jest.mocked(inboundEmailsClient.fetchInboundEmailById);
const mockMarkInboundEmailProcessed = jest.mocked(
  inboundEmailsClient.markInboundEmailProcessed,
);
const mockReanalyzeInboundEmail = jest.mocked(inboundEmailsClient.reanalyzeInboundEmail);
const mockRetryInboundEmailProcessing = jest.mocked(
  inboundEmailsClient.retryInboundEmailProcessing,
);
const mockFetchInboundEmailAuditLog = jest.mocked(
  inboundEmailsClient.fetchInboundEmailAuditLog,
);
const mockDeleteInboundEmail = jest.mocked(inboundEmailsClient.deleteInboundEmail);

const sampleList = {
  items: [
    {
      id: 'email-1',
      subject: 'Interview invite',
      fromEmail: 'recruiter@acme.com',
      toEmail: 'seeker@example.com',
      receivedAt: '2026-07-01T09:00:00.000Z',
      processed: false,
      classification: 'Interview Request',
      classificationConfidence: 90,
      suggestedAction: 'Reply to schedule the interview',
      requiresResponse: true,
      processedAt: '2026-07-01T10:00:00.000Z',
      processingStatus: 'processed' as const,
      processingError: null,
      lastProcessedAt: '2026-07-01T10:00:00.000Z',
      needsApproval: false,
    },
  ],
  total: 1,
  limit: 100,
  offset: 0,
};

const detailExtensions = {
  provider: 'postmark',
  textBody: 'Hello candidate',
  htmlBody: '<p>Hello candidate</p>',
  companyName: 'Acme Corp',
  positionTitle: 'Engineer',
  recruiterName: 'Jane',
  actionDueAt: null,
  interviewDetected: true,
  interviewDatetime: null,
  aiSummary: 'Recruiter wants to schedule an interview.',
  processingStartedAt: '2026-07-01T10:00:00.000Z',
  processingCompletedAt: '2026-07-01T10:00:00.000Z',
  processingAttempts: 1,
  forwarded: {
    isForwarded: false,
    forwardedByEmail: 'recruiter@acme.com',
    originalSenderEmail: null,
    originalSenderName: null,
    originalSubject: null,
    originalRecipient: null,
    originalSentAt: null,
    originalCompany: null,
  },
  processingTimeline: null,
  pendingApprovals: [],
};

describe('InboundEmailsPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchInboundEmails.mockResolvedValue(sampleList);
    mockFetchInboundEmailById.mockResolvedValue({
      ...sampleList.items[0],
      ...detailExtensions,
    });
    mockMarkInboundEmailProcessed.mockResolvedValue({
      ...sampleList.items[0],
      processed: true,
    });
    mockReanalyzeInboundEmail.mockResolvedValue({
      result: {
        emailId: 'email-1',
        processingStatus: 'processed',
        processingError: null,
        classificationRan: true,
        automationActions: 1,
        pendingApprovals: 0,
      },
      email: {
        ...sampleList.items[0],
        ...detailExtensions,
        processingAttempts: 2,
      },
    });
    mockRetryInboundEmailProcessing.mockResolvedValue({
      result: {
        emailId: 'email-1',
        processingStatus: 'processed',
        processingError: null,
        classificationRan: true,
        automationActions: 0,
        pendingApprovals: 0,
      },
      email: {
        ...sampleList.items[0],
        ...detailExtensions,
        processingStatus: 'processed',
        processingError: null,
        htmlBody: null,
        processingAttempts: 2,
      },
    });
    mockFetchInboundEmailAuditLog.mockResolvedValue({
      items: [
        {
          id: 'audit-1',
          inboundEmailId: 'email-1',
          actionType: 'auto_process',
          confidence: null,
          status: 'completed',
          details: {},
          resultingChanges: {},
          createdAt: '2026-07-01T10:00:00.000Z',
        },
      ],
    });
    mockDeleteInboundEmail.mockResolvedValue(undefined);
  });

  it('renders list and detail after selecting an email', async () => {
    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Interview invite')).toBeTruthy();
    expect(screen.getByText('Processed')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: /recruiter@acme.com/i }));

    await waitFor(() => {
      expect(mockFetchInboundEmailById).toHaveBeenCalledWith('email-1');
    });
    expect(await screen.findByText('Hello candidate')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Analyze$/i })).toBeNull();
    expect(screen.getByRole('button', { name: /Re-analyze/i })).toBeTruthy();
  });

  it('opens the email named in the link (?email=) without searching', async () => {
    render(
      <MemoryRouter initialEntries={['/inbound-emails?email=email-1']}>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockFetchInboundEmailById).toHaveBeenCalledWith('email-1');
    });
    expect(await screen.findByText('Hello candidate')).toBeTruthy();
  });

  it('keeps a linked email open even when it is not in the loaded list', async () => {
    mockFetchInboundEmailById.mockResolvedValue({
      ...sampleList.items[0],
      ...detailExtensions,
      id: 'email-99',
      textBody: 'Older linked email',
    });

    render(
      <MemoryRouter initialEntries={['/inbound-emails?email=email-99']}>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Older linked email')).toBeTruthy();
    // The list (which doesn't contain email-99) has loaded and is on screen.
    expect(await screen.findByRole('button', { name: /recruiter@acme.com/i })).toBeTruthy();
    expect(screen.getByText('Older linked email')).toBeTruthy();
  });

  it('shows when a forwarded email was originally sent, not just when it was forwarded', async () => {
    mockFetchInboundEmailById.mockResolvedValue({
      ...sampleList.items[0],
      ...detailExtensions,
      forwarded: {
        ...detailExtensions.forwarded,
        isForwarded: true,
        originalSentAt: '2026-10-15T23:00:03.000Z',
      },
    });
    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /recruiter@acme.com/i }));

    expect(await screen.findByText(/Originally sent Oct 15, 2026/)).toBeTruthy();
  });

  it.each([
    [true, 'Sent to', 'Original sender'],
    [false, 'Original sender', 'Sent to'],
  ])('labels the counterparty of a forward you wrote (writtenByYou=%s) as "%s"', async (writtenByYou, shown, hidden) => {
    mockFetchInboundEmailById.mockResolvedValue({
      ...sampleList.items[0],
      ...detailExtensions,
      forwarded: {
        ...detailExtensions.forwarded,
        isForwarded: true,
        originalSenderEmail: 'priya.nair@vendortwo.example',
        originalSenderName: 'Priya Nair',
        writtenByYou,
      },
    });
    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /recruiter@acme.com/i }));

    expect(await screen.findByText(shown)).toBeTruthy();
    expect(screen.queryByText(hidden)).toBeNull();
  });

  it('marks email as reviewed', async () => {
    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    await screen.findByText('Interview invite');
    await userEvent.click(screen.getByRole('button', { name: /recruiter@acme.com/i }));
    await screen.findByText('Mark reviewed');

    await userEvent.click(screen.getByRole('button', { name: /Mark reviewed/i }));

    await waitFor(() => {
      expect(mockMarkInboundEmailProcessed).toHaveBeenCalledWith('email-1', true);
    });
    expect(screen.queryByRole('button', { name: /Mark reviewed/i })).toBeNull();
  });

  it('re-runs processing from the re-analyze button', async () => {
    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    await screen.findByText('Interview invite');
    await userEvent.click(screen.getByRole('button', { name: /recruiter@acme.com/i }));
    await screen.findByRole('button', { name: /Re-analyze/i });

    await userEvent.click(screen.getByRole('button', { name: /Re-analyze/i }));

    await waitFor(() => {
      expect(mockReanalyzeInboundEmail).toHaveBeenCalledWith('email-1');
    });
  });

  it('shows retry and error for failed processing', async () => {
    const failedItem = {
      ...sampleList.items[0],
      processingStatus: 'failed' as const,
      processingError: 'Classification failed',
    };
    mockFetchInboundEmails.mockResolvedValue({
      ...sampleList,
      items: [failedItem],
    });
    mockFetchInboundEmailById.mockResolvedValue({
      ...failedItem,
      ...detailExtensions,
      htmlBody: null,
    });

    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    await screen.findByText('Interview invite');
    await userEvent.click(screen.getByRole('button', { name: /recruiter@acme.com/i }));

    expect(await screen.findByText(/Processing error:/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Retry failed processing/i })).toBeTruthy();
  });

  it('loads audit log from secondary action', async () => {
    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    await screen.findByText('Interview invite');
    await userEvent.click(screen.getByRole('button', { name: /recruiter@acme.com/i }));
    await userEvent.click(screen.getByRole('button', { name: /View audit log/i }));

    await waitFor(() => {
      expect(mockFetchInboundEmailAuditLog).toHaveBeenCalledWith('email-1');
    });
    expect(await screen.findByText('auto_process')).toBeTruthy();
  });

  it('hides non-job emails behind a "Show N hidden" toggle', async () => {
    mockFetchInboundEmails.mockResolvedValue({
      items: [],
      total: 0,
      hiddenCount: 2,
      limit: 100,
      offset: 0,
    });

    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    const toggle = await screen.findByRole('button', { name: 'Show 2 hidden non-job emails' });
    expect(mockFetchInboundEmails).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ includeHidden: true }),
      expect.anything(),
    );

    await userEvent.click(toggle);

    await waitFor(() =>
      expect(mockFetchInboundEmails).toHaveBeenLastCalledWith(
        expect.objectContaining({ includeHidden: true }),
        expect.anything(),
      ),
    );
  });

  it('shows empty state when no emails', async () => {
    mockFetchInboundEmails.mockResolvedValue({
      items: [],
      total: 0,
      limit: 100,
      offset: 0,
    });

    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText('No inbound emails match your filters.'),
    ).toBeTruthy();
  });

  it('deletes email after confirmation', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);

    render(
      <MemoryRouter>
        <InboundEmailsPage />
      </MemoryRouter>,
    );

    await screen.findByText('Interview invite');
    await userEvent.click(screen.getByRole('button', { name: /recruiter@acme.com/i }));
    await userEvent.click(screen.getByRole('button', { name: /^Delete$/i }));

    await waitFor(() => {
      expect(mockDeleteInboundEmail).toHaveBeenCalledWith('email-1');
    });
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringContaining('Delete this email only'),
    );

    confirmSpy.mockRestore();
  });
  // The "Linked application" dropdown lists the store's applications, so an
  // application created from this page must reload the store or it is missing
  // from the dropdown until the page is reloaded.
  describe('reloads the application list after an action that can create one', () => {
    const mockAnalysis = jest.mocked(emailAutomationClient.fetchEmailAutomationAnalysis);
    const mockCreateApplication = jest.mocked(emailAutomationClient.createApplicationFromEmail);
    const mockRunAutomation = jest.mocked(emailAutomationClient.runEmailAutomation);

    async function openEmail() {
      const base = await mockAnalysis.getMockImplementation()!('email-1');
      const analysis = { ...base, canOfferApplicationCreation: true };
      mockAnalysis.mockResolvedValue(analysis);
      render(
        <MemoryRouter>
          <InboundEmailsPage />
        </MemoryRouter>,
      );
      await userEvent.click(await screen.findByRole('button', { name: /recruiter@acme.com/i }));
      return analysis;
    }

    it('"Create application" reloads it', async () => {
      await openEmail();
      mockCreateApplication.mockResolvedValue({
        success: true,
        actionType: 'create_application',
        confidence: 95,
        auditLogId: 'audit-create-1',
        changes: { applicationId: 'app-new' },
        message: 'Created application: Acme Corp / Engineer',
      });

      await userEvent.click(await screen.findByRole('button', { name: /Create application/i }));

      expect(await screen.findByText(/Created application: Acme Corp/i)).toBeTruthy();
      expect(mockRefreshData).toHaveBeenCalled();
    });

    it('"Re-analyze" reloads it', async () => {
      await openEmail();

      await userEvent.click(await screen.findByRole('button', { name: /Re-analyze/i }));

      await waitFor(() => expect(mockReanalyzeInboundEmail).toHaveBeenCalledWith('email-1'));
      await waitFor(() => expect(mockRefreshData).toHaveBeenCalled());
    });

    it('"Retry failed processing" reloads it', async () => {
      const failedItem = {
        ...sampleList.items[0],
        processingStatus: 'failed' as const,
        processingError: 'Classification failed',
      };
      mockFetchInboundEmails.mockResolvedValue({ ...sampleList, items: [failedItem] });
      mockFetchInboundEmailById.mockResolvedValue({ ...failedItem, ...detailExtensions });
      await openEmail();

      await userEvent.click(
        await screen.findByRole('button', { name: /Retry failed processing/i }),
      );

      await waitFor(() => expect(mockRetryInboundEmailProcessing).toHaveBeenCalledWith('email-1'));
      await waitFor(() => expect(mockRefreshData).toHaveBeenCalled());
    });

    it('approving a pending suggestion reloads it', async () => {
      const mockApprove = jest.mocked(emailAutomationClient.approvePendingAutomation);
      mockApprove.mockResolvedValue({
        success: true,
        actionType: 'create_application',
        confidence: 85,
        auditLogId: 'audit-approve-1',
        changes: { applicationId: 'app-new' },
        message: 'Created application: Acme Corp / Unknown role',
      });
      mockFetchInboundEmailById.mockResolvedValue({
        ...sampleList.items[0],
        ...detailExtensions,
        needsApproval: true,
        pendingApprovals: [
          {
            id: 'approval-1',
            approvalType: 'create_application_suggestion',
            label: 'Create application',
            aiConfidence: 85,
            autoApprovalThreshold: 75,
            reasonMessage: 'No existing application matches this email.',
            stopReason: 'Role not identified',
            suggestedAction: 'Identify the role, then create the application',
            currentStatus: null,
            proposedStatus: 'applied',
            candidateMatches: [],
          },
        ],
      } as unknown as Awaited<ReturnType<typeof inboundEmailsClient.fetchInboundEmailById>>);
      await openEmail();

      await userEvent.click(await screen.findByRole('button', { name: /^Approve$/i }));

      await waitFor(() => expect(mockApprove).toHaveBeenCalledWith('approval-1'));
      await waitFor(() => expect(mockRefreshData).toHaveBeenCalled());
    });

    it('"Run all" reloads it', async () => {
      const analysis = await openEmail();
      mockRunAutomation.mockResolvedValue({
        analysis,
        results: [
          {
            success: true,
            actionType: 'create_application',
            confidence: 95,
            auditLogId: 'audit-run-1',
            changes: { applicationId: 'app-new' },
            message: 'Created application: Acme Corp / Engineer',
          },
        ],
      } as Awaited<ReturnType<typeof emailAutomationClient.runEmailAutomation>>);

      await userEvent.click(await screen.findByRole('button', { name: /Run all/i }));

      expect(await screen.findByText(/Created application: Acme Corp/i)).toBeTruthy();
      expect(mockRefreshData).toHaveBeenCalled();
    });
  });

  describe('Mark as sent (#131)', () => {
    const mockAnalysis = jest.mocked(emailAutomationClient.fetchEmailAutomationAnalysis);
    const mockDraft = jest.mocked(emailAutomationClient.draftReplyFromEmail);
    const mockMarkSent = jest.mocked(emailAutomationClient.markReplySent);

    async function openDraft(linkedApplicationId: string | null) {
      const base = await mockAnalysis.getMockImplementation()!('email-1');
      mockAnalysis.mockResolvedValue({
        ...base,
        matches: { ...base.matches, linkedApplicationId },
      });
      mockDraft.mockResolvedValue({
        draft: 'Hi Jane,\n\nChecking in.\n\nSam',
        auditLogId: 'audit-draft-1',
        replyTo: { name: 'Jane', email: 'recruiter@acme.com' },
        replySubject: 'Re: Interview invite',
      });
      render(
        <MemoryRouter>
          <InboundEmailsPage />
        </MemoryRouter>,
      );
      await userEvent.click(await screen.findByRole('button', { name: /recruiter@acme.com/i }));
      await userEvent.click(await screen.findByRole('button', { name: /Draft reply/i }));
      return screen.findByRole('button', { name: /Mark as sent/i });
    }

    it('logs the draft once and says the follow-up clock restarted', async () => {
      mockMarkSent.mockResolvedValue({
        status: 'logged',
        communicationId: 'comm-1',
        applicationId: 'app-1',
        contactId: 'contact-1',
        auditLogId: 'audit-sent-1',
      });
      const button = await openDraft('app-1');

      await userEvent.click(button);

      expect(mockMarkSent).toHaveBeenCalledWith('email-1', {
        draftAuditLogId: 'audit-draft-1',
        subject: 'Re: Interview invite',
        body: 'Hi Jane,\n\nChecking in.\n\nSam',
        to: 'recruiter@acme.com',
      });
      const logged = await screen.findByRole('button', { name: /Logged as sent/i });
      expect((logged as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/Follow-up timing restarts from today/i)).toBeTruthy();
      // Today's reminders read contacts from the store, so it reloads.
      expect(mockRefreshData).toHaveBeenCalled();
      await userEvent.click(logged);
      expect(mockMarkSent).toHaveBeenCalledTimes(1);
    });

    it('is disabled until the email is linked to an application', async () => {
      const button = await openDraft(null);

      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/Link this email to an application first/i)).toBeTruthy();
    });
  });
  // Each list load reads every stored email on the server, so the page must
  // not reload the list more than it needs to (Inbound hangs ticket).
  describe('loads the list only when needed', () => {
    const renderPage = () =>
      render(
        <MemoryRouter>
          <InboundEmailsPage />
        </MemoryRouter>,
      );

    it('opening an email does not reload the list', async () => {
      renderPage();
      await userEvent.click(await screen.findByRole('button', { name: /recruiter@acme.com/i }));
      expect(await screen.findByText('Hello candidate')).toBeTruthy();
      expect(mockFetchInboundEmails).toHaveBeenCalledTimes(1);
    });

    it('while the open email is processing, polls only that email, then reloads the list once', async () => {
      jest.useFakeTimers();
      try {
        const processing = { ...sampleList.items[0], ...detailExtensions, processingStatus: 'processing' as const };
        mockFetchInboundEmailById.mockResolvedValue(processing);
        renderPage();
        await act(async () => {
          await jest.advanceTimersByTimeAsync(0);
        });
        fireEvent.click(screen.getByRole('button', { name: /recruiter@acme.com/i }));
        await act(async () => {
          await jest.advanceTimersByTimeAsync(0);
        });
        await act(async () => {
          await jest.advanceTimersByTimeAsync(6_500);
        });
        expect(mockFetchInboundEmailById.mock.calls.length).toBeGreaterThanOrEqual(3);
        expect(mockFetchInboundEmails).toHaveBeenCalledTimes(1);

        mockFetchInboundEmailById.mockResolvedValue({ ...processing, processingStatus: 'processed' });
        await act(async () => {
          await jest.advanceTimersByTimeAsync(3_500);
        });
        expect(mockFetchInboundEmails).toHaveBeenCalledTimes(2);
        await act(async () => {
          await jest.advanceTimersByTimeAsync(10_000);
        });
        expect(mockFetchInboundEmails).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it('Refresh keeps the current list on screen while it reloads', async () => {
      renderPage();
      expect(await screen.findByText('Interview invite')).toBeTruthy();
      mockFetchInboundEmails.mockReturnValueOnce(new Promise(() => {}));
      await userEvent.click(screen.getByRole('button', { name: /Refresh/i }));
      expect(screen.getByText('Interview invite')).toBeTruthy();
      expect(screen.queryByText('Loading inbound emails…')).toBeNull();
    });

    it('a failed list load shows the error, and Refresh retries and clears it', async () => {
      mockFetchInboundEmails.mockRejectedValueOnce(new Error('Server error. Please try again.'));
      renderPage();
      expect(await screen.findByText('Server error. Please try again.')).toBeTruthy();
      expect(screen.queryByText('No inbound emails match your filters.')).toBeNull();

      await userEvent.click(screen.getByRole('button', { name: /Refresh/i }));
      expect(await screen.findByRole('button', { name: /recruiter@acme.com/i })).toBeTruthy();
      expect(screen.queryByText('Server error. Please try again.')).toBeNull();
    });

    it('a replaced request that times out leaves the newer list alone', async () => {
      jest.useFakeTimers();
      try {
        // Request A never answers; a filter change starts B, which loads.
        mockFetchInboundEmails.mockImplementationOnce(
          (_filters, options) =>
            new Promise((_resolve, reject) => {
              options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            }),
        );
        renderPage();
        await act(async () => {
          await jest.advanceTimersByTimeAsync(0);
        });
        fireEvent.change(screen.getByPlaceholderText('Filter by sender'), { target: { value: 'acme' } });
        await act(async () => {
          await jest.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByRole('button', { name: /recruiter@acme.com/i })).toBeTruthy();

        await act(async () => {
          await jest.advanceTimersByTimeAsync(20_000);
        });
        expect(screen.queryByText('Loading emails took too long. Click Refresh to try again.')).toBeNull();
        expect(screen.getByRole('button', { name: /recruiter@acme.com/i })).toBeTruthy();
      } finally {
        jest.useRealTimers();
      }
    });

    // A list response the test answers by hand.
    const deferred = () => {
      let resolve!: (v: typeof sampleList) => void;
      const promise = new Promise<typeof sampleList>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };
    const otherList = {
      ...sampleList,
      items: [{ ...sampleList.items[0], id: 'email-2', fromEmail: 'hiring@vendor-b.example', subject: 'Newer list' }],
    };

    it('an older list response that lands after a newer one is ignored', async () => {
      renderPage();
      await screen.findByRole('button', { name: /recruiter@acme.com/i });
      const older = deferred();
      mockFetchInboundEmails.mockReturnValueOnce(older.promise).mockResolvedValueOnce(otherList);
      await userEvent.click(screen.getByRole('button', { name: /Refresh/i }));
      fireEvent.change(screen.getByPlaceholderText('Filter by sender'), { target: { value: 'vendor' } });
      expect(await screen.findByText('Newer list')).toBeTruthy();

      await act(async () => {
        older.resolve(sampleList);
      });
      expect(screen.getByText('Newer list')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /recruiter@acme.com/i })).toBeNull();
    });

    it('an older request that settles first does not end the newer one\'s loading', async () => {
      renderPage();
      await screen.findByRole('button', { name: /recruiter@acme.com/i });
      const older = deferred();
      const newer = deferred();
      mockFetchInboundEmails.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      await userEvent.click(screen.getByRole('button', { name: /Refresh/i }));
      fireEvent.change(screen.getByPlaceholderText('Filter by sender'), { target: { value: 'vendor' } });

      await act(async () => {
        older.resolve(sampleList);
      });
      // The newer request is still out: Refresh stays disabled until it answers.
      expect((screen.getByRole('button', { name: /Refresh/i }) as HTMLButtonElement).disabled).toBe(true);
      await act(async () => {
        newer.resolve(otherList);
      });
      expect((screen.getByRole('button', { name: /Refresh/i }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('a list request that never answers stops with a retry message', async () => {
      jest.useFakeTimers();
      try {
        mockFetchInboundEmails.mockImplementationOnce(
          (_filters, options) =>
            new Promise((_resolve, reject) => {
              options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            }),
        );
        renderPage();
        await act(async () => {
          await jest.advanceTimersByTimeAsync(20_000);
        });
        expect(screen.queryByText('Loading inbound emails…')).toBeNull();
        expect(screen.getByText('Loading emails took too long. Click Refresh to try again.')).toBeTruthy();
        // Not "you have no emails": nothing loaded, so there is no empty result to show.
        expect(screen.queryByText('No inbound emails match your filters.')).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
