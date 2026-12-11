# Shanlog

Live app: [shanlog.web.app](https://shanlog.web.app)

A private journal and research workspace built with React, TypeScript, Vite, Firebase Authentication/Firestore, and Supabase Storage. Its public welcome page links to dedicated Journal, Research, and Newspaper Articles information pages, each with an original illustration, provides Terms and Conditions that users accept when registering, and includes a contact form that opens a prefilled Gmail draft. Entries open in a book-inspired full-page editor with rich text formatting, browser spellchecking, sticky notes, and stickers. Articles can be saved with an image or clipping, publication details, source link, and key takeaway; case notes are added from inside a research project. Accounts can also organize records with tags and pins, browse a calendar, restore items from Trash, export data as JSON, Markdown, or PDF, change their nickname, request a secure password-reset email, choose a light or dark appearance, and upload images or PDFs directly from the website.

## Run locally

1. Install Node.js, then run `npm install`.
2. Create a Firebase project at [Firebase Console](https://console.firebase.google.com/).
3. In **Project settings → General → Your apps**, register a web app and copy its config values into the existing `.env` file in the project root. Use `.env.example` as the template. The messaging sender ID is optional.
4. In Firebase **Authentication → Sign-in method**, enable **Email/Password**.
5. Create a **Firestore Database** and publish `firestore.rules` in **Firestore → Rules**.
6. Create a Supabase project. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env` using the project URL and publishable key from Supabase. Never put a Supabase secret/service-role key in the browser app.
7. In Supabase **Authentication → Third-party Auth**, add the Firebase project ID used by this app.
8. Create a **private** Supabase Storage bucket named `attachments`, set a 15 MB max file size, and allow `image/jpeg`, `image/png`, `image/webp`, and `application/pdf`.
9. In the Supabase SQL Editor, run `supabase-storage-policies.sql`. Confirm that the Firebase project ID in both issuer and audience checks matches `VITE_FIREBASE_PROJECT_ID` in `.env`. The script can be rerun safely; the policies allow users to upload, read, and delete only files under their own Firebase UID path.
10. Start the app with `npm run dev`.

## Sign-in providers

Email/password sign-in is enabled through **Firebase Authentication → Sign-in method**. To enable the additional sign-in choices shown in the app:

1. Enable **Google**, **GitHub**, and **Facebook** in Firebase Authentication and complete each provider's developer-console/OAuth setup.
2. Add `localhost` and the deployed domain (for example `shanlog.web.app`) under **Authentication → Settings → Authorized domains**.
3. Enable **Phone** in Firebase Authentication. Phone authentication may require Firebase billing and a production-valid reCAPTCHA setup.
4. Use international phone-number format, such as `+1 202 555 0125`.

The app intentionally does not include Firebase or Supabase credentials. Supabase Storage keeps uploaded files private; the app stores their paths in Firestore and creates short-lived signed links when opened. You can also attach Google Drive or Dropbox share links; configure sharing access with care. After changing `.env`, restart the development server.

## Data and privacy

Records are stored in `users/{uid}/records`; uploaded files are stored privately in Supabase Storage under `{uid}/`. Items moved to Trash can be restored for 90 days. Expired items are purged by the signed-in app when it loads or syncs and hourly while it remains open; this client-side cleanup does not run while the app is closed, so deployments that require a strict server-enforced retention deadline should add a trusted scheduled backend job. Permanently removing a research project keeps its notes and articles and unlinks them from that project. The Supabase RLS policies and bucket restrictions must be configured before uploading or deleting attachments. Client-side checks are not a substitute for server-side storage policies.

For production, also configure Firebase's authorized domains and review the project's authentication, billing, and retention settings.

