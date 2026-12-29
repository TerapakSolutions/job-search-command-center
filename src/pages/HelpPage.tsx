import { Link } from 'react-router-dom';
import ContactLine from '../components/ContactLine';
import QuickStartPanel, { INBOUND_ADDRESS } from '../components/QuickStartPanel';

// One line per classification the email pipeline emits. HelpPage.test.tsx
// checks this against the server's EMAIL_CLASSIFICATIONS so it can't drift.
export const CLASSIFICATION_GLOSSARY: Record<string, string> = {
  'Application Confirmation':
    'An employer confirming it received your application. Creates an Applied application when the company and role are clear.',
  'Agreed to Submission':
    'Your own reply, at the top of a thread you forwarded, agreeing to be submitted for a role. Changes no application.',
  'Already Submitted Elsewhere':
    'Your own reply, at the top of a thread you forwarded, telling another vendor you are already submitted for the role through someone else. Changes no application.',
  'Recruiter Outreach':
    'A recruiter contacting you about a role. Creates or updates an application at Recruiter screen when the company and role are clear.',
  'Interview Request': 'An invitation to interview. Moves the application to Interviewing, sometimes after your approval.',
  Scheduling: 'Booking or confirming an interview time. Moves the application to Interviewing, sometimes after your approval.',
  'Follow-up Required': 'Someone is waiting on a reply or an action from you.',
  Offer: 'A job offer. Always waits for your approval before changing anything.',
  Rejection: 'The employer is not moving forward. Marks the matching application Rejected.',
  'General Update': 'Job-related news that needs no action (for example, "your application is under review").',
  'Not Job Related':
    'Bills, newsletters, and other non-job mail. Hidden from Inbound Emails by default; use "Show hidden non-job emails" to see them.',
  Other: 'Possibly job-related, but the AI could not place it. Stays visible so you can Re-analyze it or add it by hand.',
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white border rounded-lg p-6 space-y-3">
      <h3 className="text-lg font-medium text-gray-900">{title}</h3>
      <div className="text-sm text-gray-700 space-y-2">{children}</div>
    </section>
  );
}

// Files live in public/help-images, not public/help: a folder named like the
// /help route would make the static server redirect it. All data shown is invented.
function Screenshot({ file, alt, width, height }: { file: string; alt: string; width: number; height: number }) {
  return (
    <img
      src={`/help-images/${file}`}
      alt={alt}
      width={width}
      height={height}
      loading="lazy"
      className="max-w-full h-auto border rounded-lg"
    />
  );
}

export default function HelpPage() {
  return (
    <div className="max-w-3xl mx-auto space-y-8">
      <div>
        <h2 className="text-2xl font-semibold text-gray-900">Help</h2>
        <p className="mt-1 text-gray-600">How to get the most out of Job Search Command Center.</p>
        <p className="mt-2 text-sm text-gray-600">
          This is a free beta. See{' '}
          <Link to="/privacy" className="text-blue-600 hover:underline">
            Privacy
          </Link>{' '}
          for what is stored and who can see it.
        </p>
      </div>

      <QuickStartPanel />

      <Section title="1. Getting emails in">
        <p>
          Forward the email to <code className="font-mono text-xs">{INBOUND_ADDRESS}</code> from
          Outlook, Gmail, Apple Mail, or your phone, using the same address you sign in with:
          that is how the app knows the email is yours. Use plain Forward and don&apos;t edit the
          body; attachments are fine. In Apple Mail you can select several emails and forward
          them together, and each becomes its own entry. In other mail apps, forward one at a
          time.
        </p>
        <p>
          Forward outreach, application confirmations, interview invites, scheduling emails, and
          rejections. For a role with no email trail, add it with <strong>New application</strong>{' '}
          on Applications.
        </p>
        <p>Your forwarded emails show up on <strong>Inbound Emails</strong>, each with a classification:</p>
        <Screenshot
          file="inbound-emails.png"
          alt="Inbound Emails list with four forwarded emails labeled Interview Request, Recruiter Outreach, Application Confirmation, and Rejection."
          width={419}
          height={544}
        />
      </Section>

      <Section title="2. Goals">
        <p>
          <strong>Settings → Job search goals</strong> holds your daily, weekly, and monthly
          application targets. Today shows your progress against them, and the AI brief mentions
          when you&apos;re behind. Days run on Pacific time; weeks start Monday.
        </p>
        <Screenshot
          file="goals.png"
          alt="Job search goals in Settings, with Daily, Weekly, and Monthly boxes and a Save goals button."
          width={696}
          height={256}
        />
      </Section>

      <Section title="3. Today">
        <p>
          <strong>Due actions</strong> lists what needs doing now, such as interview prep and
          recruiter follow-ups. Use <strong>Dismiss</strong> to hide one for this visit.
        </p>
        <Screenshot
          file="due-actions.png"
          alt="Due actions on Today: a Ping recruiter card with I followed up and Dismiss buttons, and an Interview prep card."
          width={776}
          height={256}
        />
        <p>
          <strong>AI pipeline automation → Pending approvals</strong> holds changes the AI
          wasn&apos;t sure enough to make on its own. <strong>Approve</strong> (or{' '}
          <strong>Create application</strong>, for a new role) applies the change;{' '}
          <strong>Reject</strong> drops it.
        </p>
        <p>
          To correct a company or role, click the application on <strong>Applications</strong>,
          edit it, and save.
        </p>
      </Section>

      <Section title="4. Following up">
        <p>
          When a role is at Recruiter screen and you haven&apos;t been in touch for three business
          days, <strong>Due actions</strong> shows a <strong>Ping recruiter</strong> card. After
          you write to them, click <strong>I followed up</strong>. You won&apos;t be reminded about that
          recruiter again until they reply.
        </p>
        <p>
          Forward their reply and the app notices it. If they replied another way, such as by
          phone, find them on <strong>Contacts</strong> and click <strong>They replied</strong>.
          The button appears after you click <strong>I followed up</strong>.
        </p>
        <Screenshot
          file="they-replied.png"
          alt="A contact marked as followed up and waiting for their reply, with a They replied button."
          width={776}
          height={246}
        />
        <p>
          <strong>Contact next actions</strong> on Today lists the next step for each contact. When
          a step names a meeting or call and its date passes, Today tells you when to follow up. By
          default, the follow-up is due three business days after that date. To change the number of days, go to{' '}
          <strong>Settings → Follow-ups</strong>.
        </p>
        <Screenshot
          file="contact-next-actions.png"
          alt="Contact next actions on Today: a past call marked Follow-up overdue, with an update link and an Archive button."
          width={776}
          height={244}
        />
      </Section>

      <Section title="5. Preparing">
        <p>
          <strong>Upcoming interviews</strong> lists applications at Interviewing or Final round
          with an interview in the next two weeks, or with no date set yet. The date comes from the invite or scheduling
          email. If it&apos;s wrong or missing, click the application on Applications and set{' '}
          <strong>Interview date</strong> and <strong>Pipeline status</strong>.
        </p>
        <Screenshot
          file="upcoming-interviews.png"
          alt="Upcoming interviews on Today, listing two roles with interview dates and times."
          width={776}
          height={212}
        />
      </Section>

      <Section title="6. Archiving">
        <p>
          When a role goes nowhere, click <strong>Archive</strong> on the contact&apos;s card under{' '}
          <strong>Contact next actions</strong>, or set its <strong>Pipeline status</strong> to
          Ghosted / Archived. Archiving never deletes anything.
          A role you archive yourself stays archived until you change its{' '}
          <strong>Pipeline status</strong> on Applications.
        </p>
        <p>
          To archive quiet roles automatically, go to <strong>Settings → Auto-archive</strong>. It
          is off until you turn it on, it only touches Saved and Applied roles, and you choose how
          many days without activity counts as quiet. Before you save,
          it lists the roles it is about to archive. To undo it within seven days,
          open <strong>Auto-archived this week</strong> on Today and click <strong>Restore</strong>.
          A new email about an auto-archived role usually reopens it too.
        </p>
        <Screenshot
          file="auto-archived.png"
          alt="The Auto-archived this week list on Today, with a Restore button next to each role."
          width={776}
          height={207}
        />
        <p>
          <strong>Applications</strong> hides rejected and archived roles. To see them, select{' '}
          <strong>Show rejected &amp; archived</strong>.
        </p>
      </Section>

      <Section title="Troubleshooting">
        <p>
          <strong>Nothing showed up.</strong> Wait 1–2 minutes and refresh. Check Spam for a
          bounce. Make sure you forwarded rather than replied, and that you forwarded from the
          address you sign in with. If it still isn&apos;t there, <ContactLine />.
        </p>
        <p>
          <strong>Wrong company or role.</strong> Click the application on Applications and fix
          it.
        </p>
        <p>
          <strong>Email on the wrong application, or on none.</strong> Open it on Inbound Emails and
          pick the right role under <strong>Linked application</strong>. To remove the link, click{' '}
          <strong>Unlink</strong>. This doesn&apos;t change either application&apos;s status. If the
          email already updated the wrong one, correct its <strong>Pipeline status</strong> on
          Applications.
        </p>
        <Screenshot
          file="linked-application.png"
          alt="The Linked application menu on an email, set to a role, with an Unlink link under it."
          width={548}
          height={95}
        />
        <p>
          <strong>An application disappeared.</strong> It may be rejected or archived. On
          Applications, select <strong>Show rejected &amp; archived</strong>.
        </p>
        <p>
          <strong>Email classified as Other.</strong> Open it on Inbound Emails and click{' '}
          <strong>Re-analyze</strong>. If it&apos;s still Other, add the application with{' '}
          <strong>New application</strong>.
        </p>
      </Section>

      <Section title="Email classifications">
        <dl className="space-y-2">
          {Object.entries(CLASSIFICATION_GLOSSARY).map(([name, description]) => (
            <div key={name}>
              <dt className="font-medium text-gray-900">{name}</dt>
              <dd className="text-gray-600">{description}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </div>
  );
}
