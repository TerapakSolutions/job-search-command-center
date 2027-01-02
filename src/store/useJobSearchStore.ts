import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  applicationsApi,
  communicationsApi,
  contactsApi,
  clearAllRemote,
  loadAllData,
} from '../api/jobSearchClient';
import { getPersistenceMode, isDemoMode } from '../api/persistence';
import { isUnauthorized } from '../api/http';
import { createId } from '../lib/id';
import { computeReminders, followedUpContactDate } from '../lib/reminders';
import type { Application, ApplicationInput } from '../types/application';
import type { Contact, ContactInput } from '../types/contact';
import type { Interview } from '../types/interview';
import type { Reminder } from '../types/reminder';

const STORAGE_KEY = 'job-search-command-center';

interface JobSearchState {
  applications: Application[];
  contacts: Contact[];
  interviews: Interview[];
  initialized: boolean;
  loading: boolean;
  error: string | null;
  /** True only when the API itself is unreachable/failing — not for auth errors. */
  apiUnreachable: boolean;
  persistenceMode: 'api' | 'demo';
  initialize: () => Promise<void>;
  refreshData: () => Promise<void>;
  addApplication: (input: ApplicationInput) => Application;
  updateApplication: (
    id: string,
    input: Partial<ApplicationInput>,
    options?: { undo?: boolean },
  ) => void;
  deleteApplication: (id: string) => void;
  moveApplication: (id: string, status: Application['status']) => void;
  /** Undo an archive: back to the stage it was in, without counting as a new move into it. */
  undoArchive: (id: string, status: Application['status']) => void;
  addContact: (input: ContactInput) => Contact;
  updateContact: (id: string, input: Partial<ContactInput>) => void;
  deleteContact: (id: string) => void;
  /**
   * "I followed up" on a Ping recruiter nudge: log an outbound touch now and
   * restart the clock. Resolves false when the save failed and was undone.
   */
  logFollowUp: (contactId: string, now?: Date) => Promise<boolean>;
  /** "They replied" on Contacts: log their reply now, which clears "I followed up" and restarts the clock. */
  logReply: (contactId: string, now?: Date) => void;
  /** Confirm "Close thread": no more nudges for this recruiter. */
  closeContactThread: (contactId: string, now?: Date) => void;
  /** Decline the "Close thread" suggestion: the thread stays open and nudges as before. */
  keepContactThreadOpen: (contactId: string, now?: Date) => void;
  getReminders: () => Reminder[];
  getApplicationById: (id: string) => Application | undefined;
  exportData: () => string;
  importData: (json: string) => void;
  clearAll: () => void;
}

const FOLLOW_UP_SAVE_FAILED = 'Couldn\'t save "I followed up". Click it again to retry.';
const REPLY_SAVE_FAILED = 'Couldn\'t save "They replied". Click it again to retry.';

function nowIso(): string {
  return new Date().toISOString();
}

/** The server reopens an auto-archived role when you log a message on it; show the same here. */
function reopenedByActivity(applications: Application[], applicationId: string): Application[] {
  return applications.map((app) =>
    app.id === applicationId && app.status === 'ghosted' && app.autoArchivedFrom
      ? { ...app, status: app.autoArchivedFrom, autoArchivedAt: null, autoArchivedFrom: null, updatedAt: nowIso() }
      : app,
  );
}

const storeCreator = (
  set: (
    partial:
      | Partial<JobSearchState>
      | ((state: JobSearchState) => Partial<JobSearchState>),
  ) => void,
  get: () => JobSearchState,
): JobSearchState => ({
  applications: [],
  contacts: [],
  interviews: [],
  initialized: false,
  loading: false,
  error: null,
  apiUnreachable: false,
  persistenceMode: getPersistenceMode(),

  initialize: async () => {
    if (get().initialized) return;
    if (isDemoMode()) {
      set({ initialized: true, persistenceMode: 'demo' });
      return;
    }
    set({ loading: true, error: null, apiUnreachable: false });
    try {
      const data = await loadAllData();
      set({
        applications: data.applications,
        contacts: data.contacts,
        interviews: data.interviews,
        initialized: true,
        loading: false,
        persistenceMode: 'api',
        apiUnreachable: false,
      });
    } catch (err) {
      // A dead session is not a broken API — AuthGate will route to /login.
      if (isUnauthorized(err)) {
        set({ loading: false, initialized: true, persistenceMode: 'api' });
        return;
      }
      set({
        loading: false,
        initialized: true,
        error: 'Could not reach the API. Start the server or switch to demo mode.',
        apiUnreachable: true,
        persistenceMode: 'api',
      });
    }
  },

  refreshData: async () => {
    if (isDemoMode()) return;
    try {
      const data = await loadAllData();
      set({
        applications: data.applications,
        contacts: data.contacts,
        interviews: data.interviews,
        error: null,
        apiUnreachable: false,
      });
    } catch (err) {
      if (isUnauthorized(err)) return;
      set({
        error: 'Could not refresh data from the API.',
        apiUnreachable: true,
      });
    }
  },

  addApplication: (input) => {
    const timestamp = nowIso();
    const optimistic: Application = {
      id: createId(),
      ...input,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    set((state) => ({
      applications: [...state.applications, optimistic],
    }));
    if (!isDemoMode()) {
      applicationsApi
        .create(input)
        .then((saved) => {
          set((state) => ({
            applications: state.applications.map((app) =>
              app.id === optimistic.id ? saved : app,
            ),
          }));
        })
        .catch(() => {
          set((state) => ({
            applications: state.applications.filter(
              (app) => app.id !== optimistic.id,
            ),
            error: 'Failed to save application.',
          }));
        });
    }
    return optimistic;
  },

  updateApplication: (id, input, options) => {
    const previous = get().applications.find((app) => app.id === id);
    const archivedByYou = input.status === 'ghosted' && previous?.status !== 'ghosted';
    const body = {
      ...input,
      ...(options?.undo && { undo: true }),
      // Your archive wins if the quiet-days rule archived it since this page loaded.
      ...(archivedByYou && { archivedByYou: true }),
    };
    set((state) => ({
      applications: state.applications.map((app) =>
        app.id === id
          ? {
              ...app,
              ...input,
              // A stage change ends an auto-archive, as on the server.
              ...(input.status !== undefined &&
                input.status !== app.status && { autoArchivedAt: null, autoArchivedFrom: null }),
              updatedAt: nowIso(),
            }
          : app,
      ),
    }));
    if (!isDemoMode()) {
      applicationsApi
        .update(id, body)
        .then((saved) => {
          // The server ignores an undo when the role has moved on since: show where it really is.
          if (options?.undo && saved?.status && saved.status !== input.status) {
            set((state) => ({
              applications: state.applications.map((app) => (app.id === id ? saved : app)),
            }));
            return;
          }
          // A move into Applied gets its date on the server (#170). Take it, or a later form save,
          // which sends the whole form, would clear it again.
          if (!saved?.dateApplied) return;
          set((state) => ({
            applications: state.applications.map((app) =>
              app.id === id && !app.dateApplied
                ? { ...app, dateApplied: saved.dateApplied }
                : app,
            ),
          }));
        })
        .catch(() => {
          if (previous) {
            set((state) => ({
              applications: state.applications.map((app) =>
                app.id === id ? previous : app,
              ),
              error: 'Failed to update application.',
            }));
          }
        });
    }
  },

  deleteApplication: (id) => {
    const previousApps = get().applications;
    const previousContacts = get().contacts;
    const previousInterviews = get().interviews;
    set((state) => ({
      applications: state.applications.filter((app) => app.id !== id),
      contacts: state.contacts.filter((c) => c.applicationId !== id),
      interviews: state.interviews.filter((i) => i.applicationId !== id),
    }));
    if (!isDemoMode()) {
      applicationsApi.remove(id).catch(() => {
        set({
          applications: previousApps,
          contacts: previousContacts,
          interviews: previousInterviews,
          error: 'Failed to delete application.',
        });
      });
    }
  },

  moveApplication: (id, status) => {
    get().updateApplication(id, { status });
  },

  undoArchive: (id, status) => {
    get().updateApplication(id, { status }, { undo: true });
  },

  addContact: (input) => {
    const timestamp = nowIso();
    const optimistic: Contact = {
      id: createId(),
      ...input,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    set((state) => ({
      contacts: [...state.contacts, optimistic],
    }));
    if (!isDemoMode()) {
      contactsApi
        .create(input)
        .then((saved) => {
          set((state) => ({
            contacts: state.contacts.map((c) =>
              c.id === optimistic.id ? saved : c,
            ),
          }));
        })
        .catch(() => {
          set((state) => ({
            contacts: state.contacts.filter((c) => c.id !== optimistic.id),
            error: 'Failed to save contact.',
          }));
        });
    }
    return optimistic;
  },

  updateContact: (id, input) => {
    const previous = get().contacts.find((c) => c.id === id);
    set((state) => ({
      contacts: state.contacts.map((contact) =>
        contact.id === id
          ? { ...contact, ...input, updatedAt: nowIso() }
          : contact,
      ),
    }));
    if (!isDemoMode()) {
      contactsApi.update(id, input).catch(() => {
        if (previous) {
          set((state) => ({
            contacts: state.contacts.map((c) => (c.id === id ? previous : c)),
            error: 'Failed to update contact.',
          }));
        }
      });
    }
  },

  deleteContact: (id) => {
    const previous = get().contacts;
    set((state) => ({
      contacts: state.contacts.filter((c) => c.id !== id),
    }));
    if (!isDemoMode()) {
      contactsApi.remove(id).catch(() => {
        set({ contacts: previous, error: 'Failed to delete contact.' });
      });
    }
  },

  logFollowUp: (contactId, now = new Date()) => {
    const contact = get().contacts.find((c) => c.id === contactId);
    if (!contact) return Promise.resolve(false);
    const lastContactDate = followedUpContactDate(contact.lastContactDate, now);
    // Local first (the server derives followedUpAt from the activity logged
    // below), so an open tab clears the card at once.
    const followedUpAt = now.toISOString();
    const previousFollowedUpAt = contact.followedUpAt;
    set((state) => ({
      contacts: state.contacts.map((c) => (c.id === contactId ? { ...c, followedUpAt } : c)),
    }));
    if (isDemoMode() || !contact.applicationId) {
      if (lastContactDate) get().updateContact(contactId, { lastContactDate });
      return Promise.resolve(true);
    }
    // Save the activity first: if it fails, nothing changed on the server, the
    // card comes back and clicking again is the retry. Only then move the
    // contact date; if that save fails, its own rollback restores the old date
    // and keeps followedUpAt, which is already saved.
    return communicationsApi
      .create({
        applicationId: contact.applicationId,
        contactId,
        channel: 'email',
        direction: 'outbound',
        subject: 'Followed up (logged from Today)',
        body: '',
        occurredAt: followedUpAt,
      })
      .then(() => {
        if (get().error === FOLLOW_UP_SAVE_FAILED) set({ error: null });
        set((state) => ({ applications: reopenedByActivity(state.applications, contact.applicationId!) }));
        if (lastContactDate) get().updateContact(contactId, { lastContactDate });
        return true;
      })
      .catch(() => {
        set((state) => ({
          contacts: state.contacts.map((c) =>
            c.id === contactId ? { ...c, followedUpAt: previousFollowedUpAt } : c,
          ),
          error: FOLLOW_UP_SAVE_FAILED,
        }));
        return false;
      });
  },

  logReply: (contactId, now = new Date()) => {
    const contact = get().contacts.find((c) => c.id === contactId);
    if (!contact) return;
    // Local first (the server records the same from the activity below), so an
    // open tab brings the card back on time without a reload.
    const lastReplyAt = now.toISOString();
    const lastContactDate = followedUpContactDate(contact.lastContactDate, now) ?? contact.lastContactDate;
    const restore = { lastReplyAt: contact.lastReplyAt, lastContactDate: contact.lastContactDate };
    set((state) => ({
      contacts: state.contacts.map((c) => (c.id === contactId ? { ...c, lastReplyAt, lastContactDate } : c)),
    }));
    if (!isDemoMode() && contact.applicationId) {
      communicationsApi
        .create({
          applicationId: contact.applicationId,
          contactId,
          channel: 'other',
          direction: 'inbound',
          subject: 'Replied (logged from Contacts)',
          body: '',
          occurredAt: lastReplyAt,
        })
        .then(
          () => {
            if (get().error === REPLY_SAVE_FAILED) set({ error: null });
            set((state) => ({ applications: reopenedByActivity(state.applications, contact.applicationId!) }));
          },
          () => {
            // A failure the server reports saved nothing (it stores the
            // activity and the reply together), so undo it here: "They replied"
            // shows again to retry. If the save landed but the response was
            // lost, the retry adds a second activity; the reply time stays right.
            set((state) => ({
              contacts: state.contacts.map((c) => (c.id === contactId ? { ...c, ...restore } : c)),
              error: REPLY_SAVE_FAILED,
            }));
          },
        );
    }
  },

  closeContactThread: (contactId, now = new Date()) => {
    get().updateContact(contactId, { threadClosedAt: now.toISOString() });
  },

  keepContactThreadOpen: (contactId, now = new Date()) => {
    get().updateContact(contactId, { declineDetectedAt: null, threadKeptOpenAt: now.toISOString() });
  },

  getReminders: () =>
    computeReminders(get().applications, get().contacts, new Date(), get().interviews),

  getApplicationById: (id) => get().applications.find((app) => app.id === id),

  exportData: () =>
    JSON.stringify(
      {
        applications: get().applications,
        contacts: get().contacts,
        exportedAt: nowIso(),
      },
      null,
      2,
    ),

  importData: (json) => {
    const parsed = JSON.parse(json) as {
      applications?: Application[];
      contacts?: Contact[];
    };
    set({
      applications: parsed.applications ?? [],
      contacts: parsed.contacts ?? [],
    });
    if (!isDemoMode()) {
      clearAllRemote()
        .then(async () => {
          for (const app of parsed.applications ?? []) {
            // imported: the server must not date an undated Applied role today.
            const input: ApplicationInput & { imported: true } = {
              imported: true,
              company: app.company,
              roleTitle: app.roleTitle,
              jobUrl: app.jobUrl,
              workLocationType: app.workLocationType,
              location: app.location,
              salaryMin: app.salaryMin,
              salaryMax: app.salaryMax,
              payPeriod: app.payPeriod ?? null,
              employmentType: app.employmentType ?? null,
              agency: app.agency ?? null,
              submittedDate: app.submittedDate ?? null,
              dateApplied: app.dateApplied,
              status: app.status,
              notes: app.notes,
              interviewDate: app.interviewDate,
            };
            await applicationsApi.create(input);
          }
          for (const contact of parsed.contacts ?? []) {
            const input: ContactInput = {
              applicationId: contact.applicationId,
              name: contact.name,
              email: contact.email,
              linkedIn: contact.linkedIn,
              phone: contact.phone ?? null,
              title: contact.title ?? null,
              company: contact.company ?? '',
              source: contact.source ?? 'manual',
              lastContactDate: contact.lastContactDate,
              messageNotes: contact.messageNotes,
              nextAction: contact.nextAction,
              declineDetectedAt: contact.declineDetectedAt ?? null,
              threadClosedAt: contact.threadClosedAt ?? null,
              threadKeptOpenAt: contact.threadKeptOpenAt ?? null,
            };
            await contactsApi.create(input);
          }
          return loadAllData();
        })
        .then((data) => {
          if (data) set({ applications: data.applications, contacts: data.contacts });
        })
        .catch(() => {
          set({ error: 'Import saved locally but API sync failed.' });
        });
    }
  },

  clearAll: () => {
    set({ applications: [], contacts: [], interviews: [] });
    if (!isDemoMode()) {
      clearAllRemote().catch(() => {
        set({ error: 'Failed to clear remote data.' });
      });
    }
  },
});

export const useJobSearchStore = isDemoMode()
  ? create<JobSearchState>()(persist(storeCreator, { name: STORAGE_KEY }))
  : create<JobSearchState>()(storeCreator);
