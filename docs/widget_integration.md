# Embedding the ITS Support Widget

This guide shows how to add the ITS support widget to your project's website.
Once it is on your site, visitors can report problems, and each report
becomes a ticket in ITS (and a GitHub issue in your project's repository).

For a minimal example of the snippet in a page, see
[`sample-site/index.html`](../sample-site/index.html) (it points at a local ITS
dev server; use the production URL from section 2 on your own site).

## 1. Before you start

The widget figures out _which project_ a report belongs to from the address
of the page it is on (the browser's `Origin` header). There is no API key or
site tag. Your site only needs to be registered in ITS:

- **Your project exists in ITS.** Ask an ITS admin to create it if it doesn't.
- **ITS knows your site's address.** One of these must be set on the project
  (an admin edits them on **Admin → Projects**):
  - **Subdomain**: if your site is deployed on NPTS (`<name>.npts.tech` or
    `<name>-stage.npts.tech`), set the subdomain to `<name>`. This covers both
    stage and prod.
  - **Stage URL / Prod URL**: for any other address (custom domain, localhost),
    set the URL. Only the origin (`https://host:port`) is compared, so paths
    don't matter.
- **(Optional) GitHub repo.** If the project has a GitHub repository set,
  every widget report also opens an issue there.

If your site isn't registered, submissions fail with **404**. See
[Troubleshooting](#7-troubleshooting).

## 2. Add the snippet

Add this script tag to your site's `<head>`:

```html
<head>
  ...
  <script src="https://support.npts.tech/widget/v1/its-widget.js" defer></script>
</head>
```

- **Single-page apps (Vue, React, Nuxt, Next.js):** every page shares one
  `<head>`, so you add it once and the widget appears on every page.
- **Plain multi-page HTML sites:** each `.html` file has its own `<head>`,
  so add it to each page where you want the widget.

`defer` makes the script wait until the page has loaded, so it won't slow
your page down. Adding the script twice is harmless; only one widget appears.

> Load it with a `<script src>` tag as shown. Don't `import` or bundle the
> file: the widget reads its own `src` to know which ITS server to send
> reports to.

### Where to put it in common stacks

Pick the one that matches your project.

**Vue / React (Vite, Create React App):** the `<head>` of `index.html`.

**Nuxt 3:** `nuxt.config.ts`

```ts
export default defineNuxtConfig({
  app: {
    head: {
      script: [{ src: 'https://support.npts.tech/widget/v1/its-widget.js', defer: true }],
    },
  },
})
```

**Next.js (App Router):** `app/layout.tsx`

```tsx
import Script from 'next/script'

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Script
          src="https://support.npts.tech/widget/v1/its-widget.js"
          strategy="afterInteractive"
        />
      </body>
    </html>
  )
}
```

## 3. Configuration

None right now. The snippet above is the whole integration.
The widget renders inside its own Shadow DOM, so your site's CSS doesn't
change how it looks, and its CSS doesn't leak into your page.

## 4. What your users see

1. A **?** button in the corner of the page.
2. Clicking it opens a form with a title and a description.
3. A built-in, privacy-friendly verification (ALTCHA) runs automatically.
   There's no image puzzle to solve.
4. After a successful submit, the user sees a confirmation and can
   **Report another issue**.

Behind the scenes, the report becomes an **open ticket** in ITS for your
project, and a GitHub issue if your project has a repo configured.
Widget users don't have ITS accounts, so tickets have no author.

## 5. Content-Security-Policy

Skip this section if your site doesn't set a Content-Security-Policy.

If it does, add the ITS origin to these two directives in your existing policy:

```
script-src  'self' https://support.npts.tech;
connect-src 'self' https://support.npts.tech;
```

While testing against stage, use `https://support-stage.npts.tech` instead.

You don't need to change anything for CORS; ITS already allows requests
from any site.

## 6. Rate limits and errors

| Limit            | Value                    | When exceeded                          |
| ---------------- | ------------------------ | -------------------------------------- |
| Per visitor (IP) | 3 reports per 10 seconds | blocked for 5 minutes                  |
| Per project      | 50 reports per hour      | blocked until the hour window frees up |

When a limit is hit, ITS returns **429** with a `Retry-After` header, and the
widget tells the user how long to wait.

| Status | Meaning                                       |
| ------ | --------------------------------------------- |
| 201    | Ticket created                                |
| 400    | Invalid form data or verification failed      |
| 404    | This site isn't registered to any ITS project |
| 429    | Too many reports; see the limits above        |

## 7. Troubleshooting

**The ? button doesn't appear**

- Check the browser console for `[ITS widget]` warnings.
- Make sure you load it with a `<script src="...">` tag with the full URL,
  not an `import`.
- Check for CSP errors in the console (see section 5).

**Submitting fails with 404**

- Your page's origin isn't registered. Compare the address bar with the
  project's subdomain / stage URL / prod URL in ITS. `http` vs `https`
  and port numbers count. For NPTS hosts, only `https` with no port matches.

**Submitting fails with 429**

- Wait and try again; see section 6. When testing, the per-visitor limit
  is easy to hit.

**CORS errors in the console**

- Usually means the script URL or ITS server is wrong or down. Check
  `https://support.npts.tech/api/health` in your browser.

## 8. Testing before you go live

ITS has a stage server for testing. The widget sends reports to the ITS
server its script was loaded from, so to test against stage, use this
script URL instead:

```html
<script src="https://support-stage.npts.tech/widget/v1/its-widget.js" defer></script>
```

**Easiest: test on your NPTS stage site.** If your project has a stage site
(`<name>-stage.npts.tech`) and its subdomain is set in ITS, nothing else
is needed. Deploy the stage script URL there and submit a test report.

**Testing on localhost or another address:** stage ITS doesn't know that
address yet. Ask an ITS admin to set your project's **Stage URL** on stage
ITS (`https://support-stage.npts.tech`) to the exact origin you use,
e.g. `http://localhost:3000`. Otherwise you'll get a 404.

Then submit a test report and confirm it shows up in stage ITS.

> **Heads-up:** test reports still open **real GitHub issues** in your
> project's repository (labeled `its-support`). Only the ITS ticket stays on
> stage. Close those issues after testing.

Switch back to the production script URL before you deploy to production.

## Reference

- Minimal example: [`sample-site/index.html`](../sample-site/index.html)
- Widget source: [`widget/src/`](../widget/src/)
- Endpoint: [`server/api/widget/tickets.post.ts`](../server/api/widget/tickets.post.ts)
- Design decisions: [widget isolation](adr/004_widget_isolation.md),
  [captcha](adr/005_widget_captcha.md), [rate limiting](adr/006_widget_rate_limiting.md)
