# Patch Notes (1min-bulk-apikey)

Files included in this ZIP:
- `src/browser-signup.js`
- `src/cli.js`
- `.github/workflows/mint.yml`

Fixes applied:
1. Sent `Authorization: Bearer <token>` and `Content-Type: application/json` on Mailtrap API calls.
2. Handled both `address` and `email` fields when creating an inbox.
3. Switched inbox polling to `/inbound/inboxes/{inboxId}/threads` and parsed nested strings.
4. Restored `X-App-Version` and `X-Client-Platform` headers and checked chat response content.
5. Added lazy loading for `puppeteer-core` and a fallback install step in `mint.yml`.
6. Kept GitHub Secret name consistent as `MAILTRAP_TOKEN` and removed unused `jobs` input.
