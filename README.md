# The Principled Planner

A daily and long-range planner with a local Decision Check and optional source-backed web research. It runs as a static web app, works offline after its first visit, and can be installed from a secure hosted site on a phone.

## Run it locally

Serve this folder over localhost rather than opening `index.html` directly:

```powershell
python -m http.server 4173
```

Then open `http://localhost:4173`. Planner entries are saved in this browser on this device. Use **Export backup** before clearing browser data or moving to another device.

Open `http://localhost:4173/tests/smoke.html` to run the browser smoke checks. They exercise local planning, research provenance, and PWA assets, and restore the browser's saved planner data afterward. With Supabase configured, run them in a signed-out browser profile; the checks do not submit credentials or request live research.

## Enable accounts and cloud sharing

Cloud features are optional. Without a Supabase project configured, the planner remains local-only and the account/share controls explain what is unavailable.

1. Create a Supabase project and enable email/password sign-in under **Authentication → Providers**.
2. Run [`supabase/migrations/202612200001_planner_sharing.sql`](supabase/migrations/202612200001_planner_sharing.sql) in the Supabase SQL Editor.
3. If enabling live research, also run [`supabase/migrations/202612200002_decision_research_quota.sql`](supabase/migrations/202612200002_decision_research_quota.sql).
4. Edit `config.js` and set `supabaseUrl` and `supabaseAnonKey` from the project's public API settings.
5. Set the Supabase Auth Site URL to `https://jmswmfox.github.io/The-Principled-Planner/` and add that exact URL to the redirect allowlist (and `http://localhost:4173/` if testing locally). Signup and confirmation-resend requests use the current page as `emailRedirectTo`; avoid opening them from a URL with extra query parameters unless that redirect is also allowed.
6. Host the app over HTTPS, then sign in and choose **Sync local planner to cloud** to put this browser's planner into the account.

The browser uses only the project's public anon/publishable key. Never put a `service_role` key in this app or in `config.js`; private data is protected by database row-level security. Cloud syncing needs an internet connection. If the Supabase project or public keys are not set up, cloud sync and sharing are unavailable.

Signing in keeps an account-specific device-only planner draft separate from guest mode. If you have shared calendars, use the calendar picker to switch between them and your own local draft. Choosing **Sync local planner to cloud** or creating a full-calendar invitation uploads that draft; selected-item shares include only the selected snapshots. Signing out returns to the guest planner.

Invitations are email-specific links that the owner copies and sends. A recipient must sign in with the invited, verified email address. Calendar invitations grant view or edit access; selected-item invitations expose only the chosen snapshots. Public links are bearer links: anyone who has one can read only the content selected when it was created, until the owner revokes it. Photos are kept on this device and are never included in cloud sync or shared snapshots.

If sign-in reports that an email is unconfirmed, use **Resend confirmation email** in the account dialog and click the newest link. Older links may have expired or been superseded.

## Optional live Decision Check research

The local heuristic remains the default, works offline, and is not current research. To enable cited web reviews, configure and deploy the `decision-research` Supabase Edge Function:

1. Apply migration `202612200002_decision_research_quota.sql`; it enforces a limit of 8 requests per verified account per UTC day.
2. In Supabase Edge Function secrets, set `PERPLEXITY_API_KEY` and `PLANNER_ALLOWED_ORIGINS`. The origins value is a comma-separated exact list, such as `https://your-host.example,http://localhost:4173`.
3. Deploy the function from this repository with `supabase functions deploy decision-research --project-ref YOUR_PROJECT_REF`.
4. Keep the Supabase project's default function JWT verification enabled. Live requests require a signed-in account with a confirmed email.
5. Configure the static app's Supabase URL and public anon key as described above; never put the Perplexity key in `config.js`, browser storage, or source control.

The browser sends the entered subject and optional reference, selected lens, fixed principles, and request time—not the rest of the planner or attached photos—to Perplexity's Agent API. Provider retention may apply; the API's `store: false` option is not a zero-data-retention guarantee. Do not submit sensitive personal information. API usage may be billed by Perplexity; check its current pricing and terms before enabling the feature. The app saves the AI-generated readout, retrieval timestamp, and validated source links in the review archive and labels local results separately. Search coverage can lag or omit relevant information, so the retrieval time is not a promise that sources cover everything published today.

This app uses the Perplexity Agent API because its web-search responses provide source IDs and URLs suitable for the planner's archive and sharing flow. Google's Gemini Search grounding has different restrictions on storing and displaying grounded results and associated search suggestions, which do not fit this app's sharing model. Review the [Perplexity API Terms](https://www.perplexity.ai/hub/legal/perplexity-api-terms-of-service), [privacy and retention notes](https://docs.perplexity.ai/docs/resources/privacy-security), and [API pricing](https://docs.perplexity.ai/docs/getting-started/pricing) before configuring a key.

## Publish with GitHub Pages or another static host

The planner has no build step or server-side app bundle. Publish the repository root as static files; keep `index.html`, `app.js`, `styles.css`, `config.js`, `manifest.json`, `sw.js`, and the `assets/` directory together. The app uses relative asset and service-worker paths, so the repository's GitHub Pages project-site path is supported.

To publish this repository with GitHub Pages after the changes are merged to `main`:

1. In the repository, open **Settings → Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/(root)`, then save.
3. Wait for the Pages deployment to finish. The expected site URL is `https://jmswmfox.github.io/The-Principled-Planner/`.
4. Open that HTTPS URL to use the planner or install it from a supported phone browser.

For another static host, set the repository root as the publish directory and leave the build command empty. Use the full hosted app URL when configuring Supabase Auth redirects; for the Edge Function's `PLANNER_ALLOWED_ORIGINS`, use the site's origin only (for example, `https://jmswmfox.github.io`, without the repository path). `config.js` is public browser code: only configure the Supabase anon/publishable key there. Do not put service-role or Perplexity keys in the static site. No hosting or Supabase service is configured by these instructions.

## License

This project is dedicated to the public domain under [CC0 1.0 Universal](LICENSE), to the extent permitted by law. If a waiver is ineffective, CC0 provides a fallback license. This applies only to material the project contributors have the right to dedicate; it does not grant trademark, patent, or third-party rights. See the [CC0 legal code](https://creativecommons.org/publicdomain/zero/1.0/legalcode) for full terms.

## Install on a phone

Publish the static files to any HTTPS static host. Open the hosted URL on the phone and use the browser's **Install app** / **Add to Home Screen** action. On supported browsers, the planner also offers an install button. The app shell is cached for offline use; syncing, authentication, and sharing need a connection.
