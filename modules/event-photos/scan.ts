/**
 * The malware-scanning boundary for event photos (#314), the same shape as the form-upload one. No scanner is
 * connected; a photo is only ever stored as a fresh re-encoding of its decoded pixels. A REJECTED file is never stored.
 */
import { noScanner, type FormUploadScanner } from "@/modules/form-uploads/scan";

export const eventPhotoScanner: { scan: FormUploadScanner } = { scan: noScanner };
