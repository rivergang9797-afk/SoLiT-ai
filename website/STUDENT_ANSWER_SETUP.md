# Student answer flow setup

The app records successful account sign-ups and email confirmations in the
existing `scroll_events` analytics sheet as `signup_submitted` and
`signup_confirmed`. Events include account role and confirmation status, not the
email address. The landing page's separate launch-notification form records
`lead_signup`; people who opt in to lecture analysis updates also generate
`lecture_analysis_interest`. Those events record the selected role and video
availability, without an email address.

The student page saves a question, invokes the `answer-student-question` Edge
Function, and displays the lecture-grounded answer. The function validates the
signed-in student and folder enrollment, reads the private lecture profile and
question file, calls Gemini, and saves the answer server-side. Teachers can use
the same function in their dashboard to test a question against any of their
ready lectures without creating a separate student account. Test images are
temporary and removed after the request.

## Apply the database migration

Run `supabase/migrations/20261205000100_student_question_answers.sql` in the
Supabase SQL Editor. It adds answer fields and prevents students from writing
answer/status fields directly; only the Edge Function writes generated answers.

## Configure the function

Set the Gemini API key as a Supabase secret. Do not put it in website code or Git:

```sh
npx --yes supabase secrets set GEMINI_API_KEY='YOUR_GEMINI_API_KEY' --project-ref cugdugfisicesidexszp
```

The function defaults to `gemini-3.6-flash`, matching the local pipeline. To use
another model, set `GEMINI_MODEL` as a Supabase secret too.

Deploy the function from the repository root:

```sh
npx --yes supabase functions deploy answer-student-question --project-ref cugdugfisicesidexszp
```

## Deploy and verify

Deploy the Edge Function after applying the migration and setting the secret,
then push the website changes so Netlify publishes the updated app. A student
can request an answer only for a ready lecture in an assigned folder; a teacher
can test their own ready lecture. Each request makes one Gemini API call.

The analytics events appear in the existing `scroll_events` sheet. Check that
an account sign-up creates `signup_submitted`, then follow the confirmation
link and check for `signup_confirmed`. A successful launch-notification form
submission creates `lead_signup`; the optional analysis-interest checkbox also
creates `lecture_analysis_interest`. These analytics events do not include an
email address.
