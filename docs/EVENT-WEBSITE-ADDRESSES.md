# Event websites on their own addresses (#2330)

An event with "Event website" on can also be reached at its own address, such as
`campmeeting.imsda.org`. The feature is off until the server has a base domain.

## What the address does

- `/` shows the event page and `/pages/<page>` shows its published extra pages.
- Every other page goes to the main site (`APP_BASE_URL`). API routes are refused,
  apart from the event's public pictures and documents.
- Nobody is signed in there. Registration and sign-in happen on the main site.
- An unknown address goes to the main site. A website that is off goes to the
  event's page there.
- Page views on the event address are not counted in the public page numbers.
- Help there does not send problem reports; it links to the main site.

## Owner setup

1. **Turn the feature on (once).** In the xCloud environment panel add
   `EVENT_SITE_BASE_DOMAIN=imsda.org` and restart the app (no rebuild is needed).
2. **Name the address (system administrator).** In the event's "Event page"
   screen, under "Website address", type a short name such as `campmeeting` and
   save.
3. **DNS record.** In Cloudflare add a record for `campmeeting.imsda.org` that
   points to the same server as the main site, with the proxy on (orange cloud).
4. **Domain on the server.** In xCloud add `campmeeting.imsda.org` to the events
   site as an additional domain, with a certificate.
5. **Check it.** Open the address in a private window. You should see the event
   page, and "Sign in" should lead to the main site.
6. **Use it for shared links.** Only after step 5 works, turn on "Address is
   working: use it for shared links" and save. Until then, canonical and Share
   links keep naming the main site. A changed name starts with this off again.

Steps 2 to 6 repeat for each event address. A name held by an archived event can
be taken over: saving it names that event and asks you to confirm.

## Not yet verified on xCloud

xCloud's
[domain aliases page](https://xcloud.host/features/domain-aliases/) says
additional domains can be added to any site, including Docker Compose sites. It
does not say anything about sites deployed from a Git repository, and this has
not been tried on the events site. Its wildcard certificates are described only
for WordPress multisite, so plan on adding each address by name.

The app decides which address was asked for from the `Host` header alone. The
server's Nginx must therefore pass the visitor's host name through to the app
(`proxy_set_header Host $host`). If step 5 shows the normal main site on the event
address, this is the first thing to ask xCloud about. Cloudflare's cache keys
include the host name, so one address's pages are not served for another.

## Turning it off

Remove `EVENT_SITE_BASE_DOMAIN` and restart. Saved names are kept but unused.
Also remove the extra domains in xCloud and Cloudflare, because a domain that
still points at the server then shows the normal site.
