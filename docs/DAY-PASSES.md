# Day passes (#1706)

An optional feature for selling passes for single days to people who are not registering, without naming each person.
It is the **Day passes** module: off for every event until a system administrator turns it on under Event features
(that switch is audited like every module). An event that does not use it shows no page, no menu tile and no change.

## What staff do

Staff with **finance access** on the event (and system administrators) use **More, Day passes**:

1. Set the **hold time** (how long an unpaid order holds its passes, 5 minutes to 7 days) and the **order limit** (the most
   unpaid passes one buyer email may hold at once, across all passes). Until both are set, nothing is on sale.
2. Add **passes**: a name, the day it is valid (a day the event is held), a price, a quantity limit and how many of that
   pass unpaid orders may hold at once (never above the quantity limit). Nothing is pre-filled or seeded; every price
   and limit is typed by a person. A new price applies to later orders only. The limit cannot go below what is already
   paid or held, and the day cannot change once the pass has orders (switch it off and add another).
3. **Mark paid** (cash, check, or a Square card payment taken elsewhere) or **cancel** an unpaid order. This records a payment
   the office already has; it never calls Square and never charges anyone.

Nobody else (registration staff, check-in staff, read-only staff, another event's staff, club or area roles) can see the
orders or change anything. The page and every staff route check finance access on the event on the server.

4. **Clear buyer details** from an order that was never paid (cancelled, or its hold ended). The order, passes and total stay;
   the name and email are removed, and the stored retry fingerprint is overwritten with a value not derived from them. A hold that
   ended is closed in the same step, so a cleared order can't be paid later. A reason typed when an order was cancelled stays, so the
   dialogs ask staff to leave personal details out of reasons.

Order limits are counted inside the same transaction as the sale and use the buyer's email. The public order route also has two
rate limits per address: a loose one on every attempt, and a tighter one that counts only orders actually placed (a person who
mistypes a form is not held up by it). When either refuses, the message says about how long to wait.

Ordering and switching the module off lock the module's own row (shared when ordering, exclusive when switching off, before the
orders are looked for), so a first order and a switch-off cannot cross.

Dialogs ask before closing when something was typed (Close, Back and Escape alike), and every form shows the shared error summary
at the top with focus moved to it; a rule the server applies to one field (for example a pass day outside the event) shows at that
field too.

## What a buyer does

`/events/<event>/day-passes` (a 404 unless the event is public and the module is on). The buyer picks quantities, gives a
name and an email, and gets an **order code**. The order is **unpaid** and holds its passes until the hold time ends. They pay
the office quoting the code. No names of the people who will use the passes are collected.

## Stock and holds

Passes left = quantity limit minus the passes on paid orders and on unpaid orders whose hold has not ended. It is counted
inside one transaction under a row lock on the pass types, so two buyers cannot both take the last pass. An unpaid order
whose hold has ended simply stops counting; no job has to run and no status changes. If staff mark such an order paid, the
passes are taken again only if they are still free; otherwise staff are told to cancel it. Passes can be bought until the end of
their day in the event's time zone.

## Money, closeout and deleting an event

Paid day pass orders show as their own line, "Day passes (not in these totals)", on the event money report and the closeout
(finance access), with a notice while unpaid orders still hold passes. They are never part of a registration balance.
An event with any day pass order can't be deleted (it is listed in the refusal like merchandise orders, and the foreign keys
refuse it too), and the module stays on while the event has orders.

## Left out on purpose

- **Online payment.** The existing card flow belongs to registrations (`Payment`, `PaymentAttempt`, balances). A pass order is
  separate from any registration balance, so online payment would need new processor code: a hosted checkout link or Square
  order for the order total, a webhook that marks the order paid, and a hold that waits for the payment. That is a human
  decision (money and processor) and is not built.
- **Refunds** and cancelling a paid order (a finance step), and waiving a charge.
- **Emailing the buyer** a confirmation or receipt, per-person names or QR tickets, check-in of passes, and a tile on the
  Club tools tab (#2104).
- **Prices.** None ship. A price is a human decision.

## Data

Buyer name and email are stored on the order for the office to find and contact the buyer. The audit trail records ids, counts,
amounts and status changes, never the buyer's details or the typed reason.

## Open question for the office

- **How long do day pass orders (buyer names and emails) have to be kept?** Until a period is decided, nothing deletes them
  on its own. Finance staff can clear the details from an order that was never paid; paid orders keep theirs. A retention
  period for paid orders is a human decision.
