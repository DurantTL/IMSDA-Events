# Honor requirement text and facts: source and license

The files in this folder are loaded into the app by `npm run honors:sync`
(`docker-entrypoint.sh` runs it on every deploy, #2133).

| File | What it holds |
| --- | --- |
| `honor-requirements.csv` | Requirement text for each honor, one row per requirement line, with the page it came from, the date it was retrieved and its license. |
| `honor-facts.csv` | For each honor: skill level, year introduced, approval authority, and the address of its Answer Key page. No answer key text and no overview text is kept. |

## Where the text comes from

The Pathfinder Wiki (<https://wiki.pathfindersonline.org>), an official site of the
North American Division Youth Ministries. Its footer licenses the text under
Creative Commons Attribution-ShareAlike (CC BY-SA 3.0):
<https://creativecommons.org/licenses/by-sa/3.0/>.

The license covers the text only, not patch artwork, so no pictures come from it.
The app shows the same credit line wherever the text appears: "Requirement text
from the Pathfinder Wiki, North American Division Youth Ministries, licensed under
CC BY-SA 3.0. Retrieved <date>." Each row's `Source URL`, `License` and
`Retrieved On` columns are copied onto the stored set, and the sync accepts a row
only when its source is recorded in `modules/requirements/sources.ts`.

Because the license is ShareAlike, anything adapted from this text carries the
same license.

## How the files are made

`npm run requirements:fetch` reads the wiki and writes both files (see
`scripts/fetch-honor-requirements.ts`). They are reviewed and committed here;
the app never fetches the wiki. Re-run the fetch and replace the files to refresh
the text. The sync adds text only for an honor that has none, so a refreshed file
reaches the site's honors through the staff upload on the honor catalog page, which
keeps the old version.
