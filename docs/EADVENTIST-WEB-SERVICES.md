# eAdventist web services (#246)

The goal is a staff button that fetches churches and church and school officers
from eAdventist, shows a preview, and saves only what staff accept. It will not
create accounts or grant access. Until then, churches are loaded from the file
export (`docs/EADVENTIST-ORGANIZATIONS-IMPORT.md`).

eAdventist describes its services at
<https://help.eadventist.net/article/16-web-services> but does not list the
fields they return. The connection check below finds them.

## Connection check

Needs Node.js 20.9 or newer and an eAdventist account with web service access.
Nothing to install: the script has no dependencies.

```
npm run eadventist:check -- <mask>
```

`<mask>` limits the answer to one conference. It is that conference's OrgCode,
the value in the `OrgCode` column of the conference's row in the eAdventist
export. Leave it out to get everything the account can see.

It asks for the email and password (the password is not shown), makes one
request to each of the two lists, and prints field names, types and counts. It
never prints a value, saves nothing and does not touch the app. Field names come
from eAdventist's answer, so read them over before sharing them. eAdventist
allows 4 requests an hour for each list.

The sign-in is typed when the check runs. Don't put it in the repository, an
issue or a chat.

## Before the real connection is turned on

Issue #246 records what is needed first: a conference officer's authorization,
an account limited to the right role and conference, and a named owner for the
password. Running the check is not that approval, and it does download the real\nlists into memory on your computer, so clear the run with that officer first.
