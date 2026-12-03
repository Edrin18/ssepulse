# CampusPulse with daily event updates

CampusPulse remains a static site. The Campus tab displays the original Firebase posts alongside upcoming listings extracted by Gemini. The **Upcoming** filter shows the automated feed. Open a card for its dates, venue or online format when published, and a link to the source listing.

## One-time setup

1. Extract the ZIP and put its contents in your GitHub repository. Keep `.github/`, `scripts/`, and `web/` at repository root. Push to the default branch. If you are updating an existing installation, copy your working Firebase web settings into `web/config.js`. The supplied ZIP used placeholders for the Firebase Web API key and App ID.
2. In the repository, open **Settings → Secrets and variables → Actions → New repository secret**. Save your [Gemini API key](https://aistudio.google.com/app/apikey) as `GEMINI_API_KEY`. The default model is `gemini-3.1-flash-lite`. To choose a different model that supports structured outputs, add a repository variable named `GEMINI_MODEL`.
3. In Render, connect the static site to that repository and default branch. Set **Root Directory** to `web`, **Publish Directory** to `.`, leave **Build Command** empty, and turn on auto-deploy **On Commit**. If this is a new hostname, add it in Firebase Authentication under **Settings → Authorized domains**.
4. In GitHub, open **Actions → Refresh CampusPulse events → Run workflow**. Select the default branch and check that the refresh completes. The refresh job needs permission to push to that branch. If branch protection prevents the bot from pushing, the job log will report it.

The workflow is scheduled daily at **8:00 AM IST** (`30 2 * * *` UTC). GitHub can start scheduled jobs after the scheduled minute. When the feed changes, the workflow commits `web/data/events.json` and Render redeploys. If the events are unchanged, it skips the deploy. The first successful refresh fills the shipped empty feed.

## Event sources

Edit `scripts/event-sources.json` to add a public listings page that returns published event names and dates in HTML. The included sources cover SIMATS Engineering, Chennai college and tech events, and eligible hackathons. Private VIANA announcements and events published only in posters or on pages that require sign-in still need a manual post.

Gemini extracts from the configured pages. Each event must have a title and date evidence in the source text. Expired entries are hidden and removed on refresh. Source failures retain that source's last valid upcoming listings. On a full refresh failure the job stops before publishing.

## Local preview

Run `python -m http.server 8080 --directory web` from the repository root. Open `http://localhost:8080`. Sign-in requires the original Firebase project configuration and an authorized local domain.
