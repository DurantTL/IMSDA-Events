# Moving an Adventurer club's members from YMMS (#842)

A one-time move of one Adventurer club's member list into that club's roster for a club year. Running it on real
records is a human step: a staff member who is allowed to run the club import does it in the app, after checking the
preview. Nothing here runs on its own, and no real export is ever put in this repository, an issue or a pull request.

## Before you start

- The club is set up in the app, active, and its kind is Adventurer.
- You have the club's member export from YMMS as a `.csv` or `.xlsx` file, for this one club, with one row of column
  names and one row per person (500 people and 2 MB at most; a workbook with one tab of rows).

## Steps

1. Open the club's page and choose **Bring in members from YMMS**.
2. Choose the club year (this one, or next year's) and the file.
3. Match the columns. The app guesses common English names. First and last name (or full name) and birth date are
   needed, and either a role column or your statement that everyone in the file is an Adventurer.
4. Choose **Check the list**. Each row is New, Update, Needs check or Skip, with a reason. Clear **Include** to leave a
   row out.
5. Choose **Import**. The results list every row. If some were not saved, it is safe to check the list and import again
   with the same file: people already there are not added twice.
6. Add or fix the "Needs check" rows by hand on the roster, or correct the file and run it again.

## What is brought over

Name, birth date, gender, role (stored as a plain role word such as Adventurer, Counselor or Parent) and class (Little
Lamb to Helping Hand; Basic Staff Training or Master Guide for staff).

- Someone already on the roster only has blanks filled in (birth date, gender, class). Nothing is overwritten.
- Someone already on the club's roster for another club year (last, current or next) is not added again: the row
  needs a check. Carry-forward brings last year's members into the current year (in August, into the next one). Otherwise add them by hand.
- A person with no birth date on the roster is matched by name only, and only if their age there fits the file's birth
  date to within a year. A youth whose birth date makes them 18 or older needs a check.
- Next year's roster can be added to, but existing entries there can't be edited until the year starts.
- Someone who was removed from that year's roster is not remembered: if they are in the file they show as New. Leave
  them out if they should stay removed.

## What is never brought over

Health, medical and allergy information, insurance, addresses, phone numbers, email, emergency contacts, and Sterling
Volunteers columns. Those columns can't be matched, and no unmatched column is read. The file is
not stored or logged. The audit log records who ran the move, the club, the year and counts.

Class history, awards and investitures are not brought over.

## Still needed from YMMS

A sample export with made-up members (the column names and how dates, roles and classes are written), so the guesses and
the accepted words can be checked against the real layout. Until then, check the column matching and the preview
carefully. `tests/fixtures/ymms-export-synthetic.csv` is an invented layout, not YMMS's.
