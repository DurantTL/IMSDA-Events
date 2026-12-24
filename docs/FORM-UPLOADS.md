# Form file uploads (#151)

A registration form can ask for a file with a **File upload** question. Uploads are for non-health documents only;
insurance cards and medical documents are refused.

## Turning it on

1. Add a File upload question in the form builder and save the draft. Under **Who answers it**, choose **Asked once** (one set of
   files for the registration) or **Asked of each person** (#2361). It is never required.
2. In the question's settings choose the purpose, the roles that may open the files, the types and the size (10 MB at
   most), tick **Accept files**, and **Save upload settings**. Uploads are off until this is saved.
3. Publish the form.

## Where files are added and opened

- Registrants add files after registering, on their private registration page (up to three for each question, or three for
  each person for a question asked of each person, and 100 MB in all for one registration), and may remove their own, even after uploads are turned off for a question. Registrations made with a published form only; not club or group registrations.
- Staff with a chosen role (or a system administrator) see them on the registration under People, and download them
  there. A system administrator or Event Admin can place a retention hold.

## Files of each person

A file added for one person is shown with their name, on the private page and on the staff registration. The server takes
the question's "each person" setting from the published form and refuses a person who is not on that registration.

- **Removed or substituted:** the file stays and is never moved to the substitute, who starts with none. The private page
  shows it as **Someone no longer on this registration**, where the registrant can remove it. The staff registration names
  the person it was added for, or says **Anonymized person**.
- **Anonymized:** unchanged. A file is deleted automatically only when nobody else is, or was, on the registration;
  otherwise staff check it by hand (the staff list says whose it is). A file added for someone who is not anonymized is
  never deleted automatically.
- **Retention, holds and event deletion:** the same as for other files. Files are in no CSV export.

## Retention

A file is kept through the year the event ends in and then deleted by the scheduled sweep, unless it is on a hold.

## Conference club forms

Club forms take files too, with their own access and retention rules: see "File uploads" in `modules/club-forms/README.md`.

## Storage, scanning and backup

Files are stored with the other event files under `ASSET_STORAGE_DIR` (in `form-uploads/`), so they are backed up and
restored with them (`docs/BACKUPS.md`). A file deleted from the app can remain in backups until those expire.
`modules/form-uploads/scan.ts` is where a malware scanner plugs in; none is connected.
