import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import forge from "node-forge";
import { buildZip } from "@/modules/reporting/zip";
import { passDateLabel, type WalletPassDetails } from "@/modules/wallet/pass-details";

/** The IMAdventist symbol at Apple's pass icon and logo sizes. */
const passImageNames = ["icon.png", "icon@2x.png", "icon@3x.png", "logo.png", "logo@2x.png"];

export type AppleSigner = {
  certificatePem: string;
  privateKeyPem: string;
  issuerPem: string;
  passTypeId: string;
  teamId: string;
};

export function applePassJson(details: WalletPassDetails, signer: Pick<AppleSigner, "passTypeId" | "teamId">) {
  const barcode = { format: "PKBarcodeFormatQR", message: details.token, messageEncoding: "iso-8859-1" };
  return {
    formatVersion: 1,
    passTypeIdentifier: signer.passTypeId,
    teamIdentifier: signer.teamId,
    serialNumber: details.attendeeId,
    organizationName: details.organizationName,
    description: `${details.eventName} check-in pass`,
    logoText: details.organizationName,
    backgroundColor: "rgb(0, 59, 92)",
    foregroundColor: "rgb(255, 255, 255)",
    labelColor: "rgb(200, 220, 232)",
    relevantDate: details.startsAt.toISOString(),
    expirationDate: details.expiresAt.toISOString(),
    barcodes: [barcode],
    eventTicket: {
      primaryFields: [{ key: "event", label: "EVENT", value: details.eventName }],
      secondaryFields: [{ key: "attendee", label: "ATTENDEE", value: details.attendeeName }],
      auxiliaryFields: [
        { key: "dates", label: "DATES", value: passDateLabel(details) },
        ...(details.location ? [{ key: "location", label: "LOCATION", value: details.location }] : []),
      ],
      backFields: [{ key: "note", label: "CHECK-IN", value: "Show this code at check-in. Staff can also look you up by name." }],
    },
  };
}

let imageCache: Array<{ name: string; data: Buffer }> | undefined;
const readPassImages = () => (imageCache ??= passImageNames.map((name) => ({ name, data: readFileSync(path.join(process.cwd(), "public", "brand", "wallet", name)) })));

/** A detached PKCS#7 signature over the manifest, carrying Apple's intermediate certificate. */
function signManifest(manifest: Buffer, signer: AppleSigner) {
  const certificate = forge.pki.certificateFromPem(signer.certificatePem);
  const signed = forge.pkcs7.createSignedData();
  signed.content = forge.util.createBuffer(manifest.toString("binary"));
  signed.addCertificate(certificate);
  signed.addCertificate(forge.pki.certificateFromPem(signer.issuerPem));
  signed.addSigner({
    key: forge.pki.privateKeyFromPem(signer.privateKeyPem) as forge.pki.rsa.PrivateKey,
    certificate,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() as unknown as string },
    ],
  });
  signed.sign({ detached: true });
  return Buffer.from(forge.asn1.toDer(signed.toAsn1()).getBytes(), "binary");
}

/** The `.pkpass` file: a zip of pass.json, images, the manifest of their hashes and its signature. */
export function buildApplePass(details: WalletPassDetails, signer: AppleSigner) {
  const files: Array<{ name: string; data: Buffer }> = [
    { name: "pass.json", data: Buffer.from(JSON.stringify(applePassJson(details, signer)), "utf8") },
    ...readPassImages(),
  ];
  const manifest = Buffer.from(JSON.stringify(Object.fromEntries(
    files.map((file) => [file.name, createHash("sha1").update(file.data).digest("hex")]),
  )), "utf8");
  return buildZip([...files, { name: "manifest.json", data: manifest }, { name: "signature", data: signManifest(manifest, signer) }]);
}
