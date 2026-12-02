import { ExactValue } from "@/components/exact-value";
import styles from "@/components/club-certificates.module.css";
import { formatCertificateCode } from "@/modules/club-certificates/domain";
import { certificateQr, certificateVerifyUrl } from "@/modules/club-certificates/qr";

/** The small check corner of a certificate (#2052): a QR code to the public check page, the number, and where to check it by hand. */
export function VerifyCorner({ code, host }: { code: string; host: string }) {
  const qr = certificateQr(certificateVerifyUrl(code));
  return (
    <div className={styles.verify}>
      <svg aria-label="QR code that opens the page to check this certificate" className={styles.verifyQr} role="img" shapeRendering="crispEdges" viewBox={`-2 -2 ${qr.size + 4} ${qr.size + 4}`}>
        <path d={qr.path} fill="currentColor" />
      </svg>
      <span className={styles.verifyText}>
        <span>{"Verification number "}<ExactValue>{formatCertificateCode(code)}</ExactValue></span>
        <span>{"Check it at "}<ExactValue>{`${host}/verify`}</ExactValue></span>
      </span>
    </div>
  );
}
