# Attendee community

The community is event-scoped and disabled until a communications manager
publishes its conduct agreement. Only a verified attendee account that still
matches an active submitted or confirmed registration can view or mutate it.
Staff preview never impersonates an attendee and cannot post.

The attendee page is `/account/events/[eventSlug]/community`; the event page
only shows the official updates and a card linking to it.

Each top-level post has a topic (General, Questions, Rides, Prayer). The feed
filters by topic on the server; replies belong to their post's topic. A person
may add one "Amen" to a visible post or reply and take it back, under the same
access and conduct checks as posting. Staff can pin a visible top-level post;
pinned posts lead the first page and are left out of the dated pages. Hiding,
removing or deleting a post unpins it.

Two extras sit on the attendee page, each only when its own module is on, and
both reuse that module's rules; the community adds none. "Who is coming" is the
networking page's people list (docs/NETWORKING.md): names are listed only once
the viewer has joined networking, and someone who may not take part sees
nothing of it. Event photos (docs/decisions/0023) appear as a "Recent photos"
strip of the newest 12 the photos page would show, in All topics only and not
in search results, with that page's upload form for sharing. The strip is
separate from the posts so their pinned-first order and paging stay unchanged.
Removal requests stay on the photos page. The strip and upload show only while
the viewer can use the feed, and neither appears in the staff preview.

A photo shared from the community's share box also becomes a General post
(`CommunityPost.photoId`) whose text is the photo's description; sharing from
there follows the posting rules, and is off while new posts are paused. Photos
uploaded on the photos page make no post. Others see a photo post, its replies,
counts, search hits and notifications only while event photos would show them
the photo (`modules/event-photos/visibility.ts`); every attendee read and write
of posts goes through that. Its author sees it marked while it waits or is
hidden, without Amen or replies. It takes its place in the feed, and sends
"all new activity" notifications, at the photo's first approval. It cannot be
edited. Its author's "Delete photo and post" deletes the photo. On that and any
other deletion of an approved photo (staff removal, anonymization, the photos'
90-day clean-up) the post loses its text and, if it has replies or reports, is
left as a deleted post is, keeping them; after the clean-up it says the photo is
no longer available (`modules/community/photo-posts.ts`). A post with neither,
or whose photo was never approved, is deleted outright. Others can ask for a
post's photo to be removed from the post, with the photos page's own request. Hiding or removing the post in moderation
also takes the photo out of the strip; the photos page is unchanged. The
staff preview says a post has a photo but does not show it.

The community closes `closeAfterDays` (default 30) after the event ends. It is
then read-only until `retentionDays` after the event, when its posts are
deleted. The same people read it under the same checks (community on, event
not archived, active registration, current conduct version accepted, photo
visibility): feed, topics, search, replies, photo posts, notifications and
"Recent photos". Posts, replies, edits, Amen, photo sharing, the notification
choice, accepting the conduct agreement and new notifications are refused, so
nobody new gets in. Reporting a post, asking for a photo to be removed,
deleting your own post or photo and marking notifications read still work.
From the deletion date attendees get nothing and those are refused too.
Turning the community off still hides it at once; pausing new posts or replies
changes nothing once it is closed. The conduct text cannot be
changed once closed, since nobody could accept a new version. A photo approved
after closing keeps its place from when it was shared and sends nothing. "Who is coming"
keeps the networking rules. Staff moderation is unchanged, and so is retention
pruning. A save cannot set the community to stay open longer than posts are
kept.

Posting requires acceptance of the current conduct version. Changing the
conduct text increments that version, so every participant must accept the
revision before posting again. Discussion is intentionally one reply level deep
to keep moderation usable on phones during the event.

Reports are private to staff with `MANAGE_COMMUNICATIONS`. Hiding or removing a
post preserves its audit trail while replacing its body in attendee views.
Notifications are in-app only: `NONE`, replies to the participant's posts, or
all new activity. No email is sent by changing this preference.

A new top-level post may carry a poll (not a reply or a photo post): the text is
the question, with two to five options of up to 80 characters that are never
edited. Each account has one vote, which it may change or take back while the
community is open, under the same checks as Amen (so pausing new posts does not
stop it). Counts and percentages, never who voted, show to a viewer who has voted,
to the author, and to everyone once the community is read-only. A poll post's text
cannot be edited, so nobody votes on changed wording. Hiding or removing the post hides the poll. When the author
deletes it the votes and options go; a post that was reported keeps its option
text, with its own, for staff. Staff moderation shows options and counts.

Typing "@" in a post or reply suggests only people who already show as the author
of a visible post or reply in this community, never the writer, so suggestions
reveal nothing about who is registered. A person is referred to by one of those
post ids, never an account id; the server applies the same rule to each, keeps
only mentions whose "@Name" is in the text (the longest name where one starts
another, the later pick of two with one name, at most five a post) and highlights
them. A mention sends one in-app notification unless the person chose None, and a
post sends at most five in its life. An edit tells only people newly mentioned and
removes the unread notification of a name it drops. Edits are rate limited. Photo
descriptions take no mentions.

Votes and mention rows are deleted with their post, at retention, and for the
accounts of an anonymized person (`modules/community/erasure.ts`). "@Name" typed
in other people's posts stays as plain text until those posts reach retention.

## Points and badges

An adult account sees its own points, badges and history per event at `/account/community-points`; there is no ranking.
Points and history are private. Badges are too, unless the account turns on "Show my badges to others in event
communities" there (off by default, adults by the same rule as author photos): then the badge names alone show beside
its name on shown posts, replies, search results and "Who is coming", never on staff screens or in club groups. Turning it
off counts at once, and anonymization turns it off. `CommunityPointAward` holds one row per account, event and kind (`points-domain.ts`), so nothing
counts twice and the history outlives the posts. Rows are written after the action has been saved, so a points failure
never fails it; posts, replies, votes, photos and check-ins still held are also filled in when the owner opens the page,
and posts and votes before an event's posts are pruned (pruning goes ahead if that fails). Only events whose community
is on gain check-in and photos-page points. A check-in counts only for the account's own person (linked, or the same
email and name), and is taken back if it is undone or the person link it was found through is corrected, but not when
a name is edited or records are merely deleted. Each post, photo and check-in row remembers what it rests on: staff hiding or removing that one moves it to
another that counts or drops it (a sync repeats this while the source is held); the author's own deletion does not. Anonymizing a person deletes their rows and marks
their accounts so none are written again, and deleting an event or account cascades. Separate from club points and
honors.

## Author photos

An account may choose, on its profile page, "Show my photo to others in event communities and club groups" (off by
default, adults only; `modules/profile-photos/shared-photos.ts`). "Adults only" refuses a youth account, an under-18
roster row or registration for the linked person (with no link, a record with the same email and name), and a roster
match as a minor. Then its own profile photo shows over its initials on
its visible posts and replies, in search results, in "@" suggestions and beside its name in "Who is coming". Hidden,
removed and deleted posts and the staff screens keep initials. The pictures load from routes keyed by a post or a
networking profile, never an account, which check again that this viewer can read that item and that the owner still
opts in and has a photo. Every refusal is the same "no photo". Responses are private and not cached.

There is no separate photo report: report the post. A system administrator removes the photo under Staff and access:
open the person and choose **Remove photo** under "Registration account photo" (find them by name or email; the
staff community screen shows a post author's email). Removing it deletes the files, turns the choice off and tells the
person on their profile.

Retention is measured from the event end, and each event's community is its own.
The authenticated outbox sweep also deletes community posts after the configured
number of days (one year unless event staff chose another); database cascades
remove their replies, reports, and notifications.
