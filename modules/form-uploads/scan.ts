/**
 * The malware-scanning boundary for form uploads (#151). No scanner is connected: the default reports that nothing was
 * scanned, and the file is stored after the type and size checks alone. A scanner is added by replacing `formUploadScanner`
 * with one that returns CLEAN or REJECTED (and updating the note on the staff files panel). A rejected file is never written, and a scanner that throws refuses the upload.
 */
export type FormUploadScanVerdict = "CLEAN" | "REJECTED" | "NOT_SCANNED";

export type FormUploadScanner = (file: { bytes: Uint8Array; contentType: string }) => Promise<FormUploadScanVerdict>;

export const noScanner: FormUploadScanner = async () => "NOT_SCANNED";

export const formUploadScanner: { scan: FormUploadScanner } = { scan: noScanner };
