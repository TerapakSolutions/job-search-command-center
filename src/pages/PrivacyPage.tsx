import { Link } from 'react-router-dom';
import ContactLine from '../components/ContactLine';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-lg font-medium text-gray-900">{title}</h3>
      <div className="text-sm text-gray-700 space-y-2">{children}</div>
    </section>
  );
}

export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-gray-100 px-4 py-10">
      <div className="max-w-2xl mx-auto bg-white border rounded-lg p-8 space-y-6">
        <div>
          <h2 className="text-2xl font-semibold text-gray-900">Privacy</h2>
          <p className="mt-1 text-sm text-gray-600">
            Job Search Command Center is a free beta run by one person. This page
            says plainly what happens to your information.
          </p>
        </div>

        <Section title="What is stored">
          <p>
            <strong>Your Google profile:</strong> your name, email address, and profile photo,
            used to sign you in and, if you send a problem report, so we can reply to you.
          </p>
          <p>
            <strong>Emails you forward:</strong> the full text of each email, plus what the app
            extracts from it (company, role, recruiter, dates, a short summary).
          </p>
          <p>
            <strong>What you enter:</strong> applications, contacts, notes, interviews, and goals.
          </p>
          <p>
            <strong>Problem reports:</strong> if you use Report a problem, your message, your email
            address, the page you were on, your browser and device details, and the time you sent it.
          </p>
        </Section>

        <Section title="Where it is stored, and who can see it">
          <p>
            Everything is kept in one database on one server, hosted by Fly.io in San Jose,
            California. Fly.io also keeps automatic disk snapshots for 5 days. The person who runs
            the app can access the server and database, and so can read what is stored there.
          </p>
          <p>
            Other users cannot see the emails you forward. One exception: an email sent straight
            to the shared inbound address (not forwarded by you) is matched by its sender, so
            anyone who saved that sender as a contact can see it.
          </p>
        </Section>

        <Section title="Who else handles your data">
          <p>
            <strong>Google</strong> signs you in and runs the AI, which processes your email text
            and job search data, as described below. <strong>Postmark</strong> receives every email
            you forward and delivers it to the app (
            <a
              href="https://postmarkapp.com/privacy-policy"
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 hover:underline"
            >
              Postmark privacy
            </a>
            ). Brief emails are off for now. If they are turned on, Postmark will also deliver your
            daily brief to your inbox, with your name, email address and the brief&apos;s text.{' '}
            <strong>Fly.io</strong> hosts the server and database. If you donate,{' '}
            <strong>Stripe</strong> runs the payment page (
            <a
              href="https://stripe.com/privacy"
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 hover:underline"
            >
              Stripe privacy
            </a>
            ). You enter your name, email address and payment details there, and Stripe keeps them.
            The app sends Stripe nothing about you, only the amount. We can see your name, email
            address and the amount in our Stripe account, and Stripe may email you a receipt.{' '}
            If you click Open in Outlook on a draft reply, your browser sends{' '}
            <strong>Microsoft</strong> the draft, who it&apos;s to and its subject, so Outlook can
            open it for you to edit and send. Unless your sign-in email address is an @gmail.com,
            @googlemail.com, @outlook.com, @hotmail.com, @live.com, @msn.com, @yahoo.com,
            @icloud.com, @me.com, @aol.com, @proton.me or @protonmail.com address, Microsoft also
            gets your sign-in email address, so Outlook opens the right account.{' '}
            <strong>Google Analytics</strong> counts which screens are opened, with its own
            cookies but no personal data. If you use Report a problem, your message, your email
            address and the page you were on go to our team on <strong>Slack</strong> and, through Postmark, to our feedback inbox, so we
            can read and answer it.
          </p>
        </Section>

        <Section title="AI processing">
          <p>
            The AI is Google&apos;s Gemini, run on Google Cloud. Here is what the app sends it:
          </p>
          <p>
            <strong>To sort and summarize your email:</strong> the subject, sender and text of each
            email the app receives, whether you forwarded it or it was sent straight to the
            app&apos;s address.
          </p>
          <p>
            <strong>For the daily brief:</strong> a summary of your job search. It includes your
            goals and application counts, the companies, roles, stages and dates in your pipeline,
            your upcoming interviews, the subjects and senders of recent recruiter emails, and the
            subjects of recent messages logged in the app.
          </p>
          <p>
            <strong>When you click Draft reply:</strong> that email, including any earlier
            messages quoted in it, what the app extracted from it, your name, and the other
            person&apos;s name and email address. If the email is linked to an application, also its
            stage, agency, and applied, submitted and interview dates.
          </p>
          <p>
            <strong>If chat is turned on for your account:</strong> your question, the recent
            conversation, the brief, your goal progress, your pipeline numbers, and the companies,
            roles, stages and dates of your active applications and upcoming interviews.
          </p>
          <p>
            If you ask chat about the job market, the app may also run a <strong>Google Search</strong>{' '}
            on a short general topic that the AI writes, such as &ldquo;platform engineer
            hiring&rdquo;. Your question and pipeline are not sent to that search, but the AI
            writes the topic after reading them. The app runs the search only if every word of the
            topic is on its list of everyday job words, such as &ldquo;senior&rdquo; or
            &ldquo;nurse&rdquo;, and the app checks the topic for companies in your pipeline.
            Numbers, links and email addresses are never sent. A name or place that is also an
            everyday job word, such as &ldquo;Ruby&rdquo; or &ldquo;Mobile&rdquo;, could still get
            through.
          </p>
          <p>
            Google says it doesn&apos;t use this data to train its AI models without our permission.
            See{' '}
            <a
              href="https://docs.cloud.google.com/vertex-ai/generative-ai/docs/vertex-ai-zero-data-retention"
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 hover:underline"
            >
              how Google Cloud&apos;s AI handles data
            </a>
            . Google may store some of it briefly, for up to 24 hours, to answer faster, and may log
            some of it to check for abuse. It says it keeps job market searches for up to 3 days, and we can&apos;t turn that off.
          </p>
          <p>
            On November 17, 2026, the app moved from OpenAI to Gemini. Data sent to OpenAI before
            that is covered by{' '}
            <a
              href="https://openai.com/policies/"
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 hover:underline"
            >
              OpenAI&apos;s terms
            </a>
            . If Gemini has a serious problem, we may switch back to OpenAI.
          </p>
        </Section>

        <Section title="If the AI limit is reached">
          <p>
            The app is free, and its AI runs on a daily budget. If that budget is used up, the
            AI pauses until the next day, Pacific time. Your forwarded emails are still saved and
            sorted by simpler built-in rules, and the daily brief is written without AI until then.
            Draft reply gives you a basic template instead, and chat pauses. Chat also has smaller
            daily limits of its own.
          </p>
        </Section>

        <Section title="What the app does not do">
          <p>
            No ads. Google Analytics counts which screens are opened, never what is on a screen,
            what you type, or who you are. It sets its own cookies (_ga) to count visits;
            visitors in the EU, UK and Switzerland get no analytics cookies. The other cookie
            keeps you signed in.
          </p>
        </Section>

        <Section title="Deleting your data">
          <p>
            You can download your applications and contacts at any time with{' '}
            <strong>Export</strong> in Settings.
          </p>
          <p>
            <strong>Delete</strong> on an email hides it from the app, but does not erase it from
            the database. To have your emails or your whole account permanently removed,{' '}
            <ContactLine />.
          </p>
        </Section>

        <Section title="Good to know">
          <p>
            Forward emails from the same address you sign in with; that is how the app knows they
            are yours. Days and goals are counted on Pacific time.
          </p>
          <p>
            If you have questions, <ContactLine />.
          </p>
        </Section>

        <p className="text-sm">
          <Link to="/" className="text-blue-600 hover:underline">
            Back to the app
          </Link>
        </p>
      </div>
    </div>
  );
}
