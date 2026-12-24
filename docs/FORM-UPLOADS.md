# Form file uploads (#151)

A registration form can ask for a file with a **File upload** question. Uploads are for non-health documents only;
insurance cards and medical documents are refused.

## Turning it on

1. Add a File upload question in the form builder and save the draft. It applies once per registration and is never required.
2. In the question's settings choose the purpose, the roles that may open the files, the types and the size (10 MB at
   most), tick **Accept files**, and **Save upload settings**. Uploads are off until this is saved.
3. Publish the form.

## Where files are added and opened

- Registrants add files after registering, on their private registration page (up to three for each question), and may
  remove their own, even after uploads are turned off for a question. Registrations made with a published form only; not club or group registrations.
- Staff with a chosen role (or a system administrator) see them on the registration under People, and download them
  there. A system administrator or Event Admin can place a retention hold.

## Retention

A file is kept through the year the event ends in and then deleted by the scheduled sweep, unless it is on a hold.

## Conference club forms

Club forms take files too, with their own access and retention rules: see "File uploads" in `modules/club-forms/README.md`.

## Storage, scanning and backup

Files are stored with the other event files under `ASSET_STORAGE_DIR` (in `form-uploads/`), so they are backed up and
restored with them (`docs/BACKUPS.md`). A file deleted from the app can remain in backups until those expire.
`modules/form-uploads/scan.ts` is where a malware scanner plugs in; none is connected.
