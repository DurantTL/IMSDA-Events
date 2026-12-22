import { createPrivateKey, generateKeyPairSync, X509Certificate } from "node:crypto";
import forge from "node-forge";

/**
 * The Apple pass certificate, without a Mac (#267): the server makes a private key and a certificate request, the
 * system administrator gives the request to Apple, and Apple's certificate comes back here. The key never leaves the server.
 */

export class AppleCertificateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppleCertificateError";
  }
}

export function createCertificateRequest(commonName: string) {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const key = forge.pki.privateKeyFromPem(privateKey) as forge.pki.rsa.PrivateKey;
  const request = forge.pki.createCertificationRequest();
  request.publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
  request.setSubject([{ name: "commonName", value: commonName }, { name: "countryName", value: "US" }]);
  request.sign(key, forge.md.sha256.create());
  return { privateKeyPem: privateKey, requestPem: forge.pki.certificationRequestToPem(request) };
}

/** Reads the certificate Apple returned (.cer is DER; PEM is accepted too) and checks it belongs to our request. */
export function readPassCertificate(file: Buffer, privateKeyPem: string, issuerPem: string, now = new Date()) {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(file);
  } catch {
    throw new AppleCertificateError("That file is not a certificate. Upload the .cer file Apple gave you.");
  }
  if (!certificate.checkPrivateKey(createPrivateKey(privateKeyPem))) {
    throw new AppleCertificateError("That certificate was not made from the latest request file. Download a new request and use it with Apple.");
  }
  if (!certificate.verify(new X509Certificate(issuerPem).publicKey)) {
    throw new AppleCertificateError("That certificate was not issued by Apple's current (G4) authority.");
  }
  const subject = new Map(certificate.subject.split("\n").map((line) => {
    const at = line.indexOf("=");
    return [line.slice(0, at), line.slice(at + 1)] as const;
  }));
  const passTypeId = subject.get("UID");
  const teamId = subject.get("OU");
  if (!passTypeId?.startsWith("pass.") || !teamId) {
    throw new AppleCertificateError("That is not a Pass Type ID certificate. In Apple's portal, create it under Identifiers, Pass Type IDs.");
  }
  const expiresAt = new Date(certificate.validTo);
  if (!(expiresAt.getTime() > now.getTime())) throw new AppleCertificateError("That certificate has already expired.");
  return { certificatePem: certificate.toString(), passTypeId, teamId, expiresAt };
}
