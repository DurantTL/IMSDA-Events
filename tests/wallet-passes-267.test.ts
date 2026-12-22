import { execFileSync } from "node:child_process";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import forge from "node-forge";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCertificateRequest, readPassCertificate } from "@/modules/wallet/apple-certificate";
import { buildApplePass } from "@/modules/wallet/apple-pass";
import { APPLE_WWDR_G4_PEM } from "@/modules/wallet/apple-wwdr";
import { buildGoogleSaveUrl, googleSavePayload } from "@/modules/wallet/google-pass";
import type { WalletPassDetails } from "@/modules/wallet/pass-details";

const details: WalletPassDetails = {
  organizationName: "Iowa-Missouri Conference",
  attendeeId: "cm0attendee000000000000001",
  attendeeName: "Sample Attendee",
  eventId: "cm0event00000000000000001",
  eventName: "Sample Camp Meeting",
  location: "Sample Campus",
  startsAt: new Date("2027-06-02T15:00:00Z"),
  endsAt: new Date("2027-06-06T18:00:00Z"),
  timezone: "America/Chicago",
  token: `imsda-pass.v1.${"a".repeat(120)}.${"b".repeat(43)}`,
  expiresAt: new Date("2027-06-08T18:00:00Z"),
};

/** A stand-in for Apple's intermediate, and what Apple does with our request. */
function testAuthority() {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const attributes = [{ name: "commonName", value: "Test Authority" }];
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = "01";
  certificate.validity.notBefore = new Date("2026-01-01");
  certificate.validity.notAfter = new Date("2036-01-01");
  certificate.setSubject(attributes);
  certificate.setIssuer(attributes);
  certificate.setExtensions([{ name: "basicConstraints", cA: true }]);
  certificate.sign(keys.privateKey, forge.md.sha256.create());
  const issue = (requestPem: string) => {
    const request = forge.pki.certificationRequestFromPem(requestPem);
    const leaf = forge.pki.createCertificate();
    leaf.publicKey = request.publicKey!;
    leaf.serialNumber = "02";
    leaf.validity.notBefore = new Date("2026-01-01");
    leaf.validity.notAfter = new Date("2028-01-01");
    leaf.setSubject([
      { type: "0.9.2342.19200300.100.1.1", value: "pass.org.example.test" },
      { name: "commonName", value: "Pass Type ID: pass.org.example.test" },
      { shortName: "OU", value: "TEAM123456" },
    ]);
    leaf.setIssuer(attributes);
    leaf.sign(keys.privateKey, forge.md.sha256.create());
    return Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(leaf)).getBytes(), "binary");
  };
  return { pem: forge.pki.certificateToPem(certificate), issue };
}

function unzip(zip: Buffer) {
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const method = zip.readUInt16LE(offset + 8);
    const size = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const name = zip.toString("utf8", offset + 30, offset + 30 + nameLength);
    const body = zip.subarray(offset + 30 + nameLength, offset + 30 + nameLength + size);
    files.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body));
    offset += 30 + nameLength + size;
  }
  return files;
}

const now = new Date("2027-01-01T00:00:00Z");
const folder = mkdtempSync(path.join(tmpdir(), "wallet-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("Apple Wallet pass (#267)", () => {
  let authority: ReturnType<typeof testAuthority>;
  let request: ReturnType<typeof createCertificateRequest>;
  let certificate: Buffer;
  beforeAll(() => {
    authority = testAuthority();
    request = createCertificateRequest("Test request");
    certificate = authority.issue(request.requestPem);
  });

  it("reads the Pass Type ID, team and expiry from the certificate", () => {
    const read = readPassCertificate(certificate, request.privateKeyPem, authority.pem, now);
    expect(read).toMatchObject({ passTypeId: "pass.org.example.test", teamId: "TEAM123456" });
    expect(read.expiresAt.getUTCFullYear()).toBe(2028);
  });

  it("refuses a certificate for another key, another authority, or one that has expired", () => {
    const other = createCertificateRequest("Other");
    expect(() => readPassCertificate(certificate, other.privateKeyPem, authority.pem, now)).toThrow(/latest request/);
    expect(() => readPassCertificate(certificate, request.privateKeyPem, APPLE_WWDR_G4_PEM, now)).toThrow(/G4/);
    expect(() => readPassCertificate(certificate, request.privateKeyPem, authority.pem, new Date("2029-01-01"))).toThrow(/expired/);
    expect(() => readPassCertificate(Buffer.from("nonsense"), request.privateKeyPem, authority.pem, now)).toThrow(/not a certificate/);
  });

  it("builds a signed pass whose barcode is only the check-in code", () => {
    const read = readPassCertificate(certificate, request.privateKeyPem, authority.pem, now);
    const files = unzip(buildApplePass(details, {
      certificatePem: read.certificatePem,
      privateKeyPem: request.privateKeyPem,
      issuerPem: authority.pem,
      passTypeId: read.passTypeId,
      teamId: read.teamId,
    }));
    const pass = JSON.parse(files.get("pass.json")!.toString("utf8"));
    expect(pass.barcodes).toEqual([{ format: "PKBarcodeFormatQR", message: details.token, messageEncoding: "iso-8859-1" }]);
    expect(pass.serialNumber).toBe(details.attendeeId);
    expect(Object.keys(JSON.parse(files.get("manifest.json")!.toString("utf8"))).sort())
      .toEqual(["icon.png", "icon@2x.png", "icon@3x.png", "logo.png", "logo@2x.png", "pass.json"]);

    for (const [name, data] of [["manifest.json", files.get("manifest.json")!], ["signature", files.get("signature")!], ["authority.pem", Buffer.from(authority.pem)]] as const) {
      writeFileSync(path.join(folder, name), data);
    }
    // Throws unless the detached signature really covers the manifest.
    execFileSync("openssl", ["smime", "-verify", "-binary", "-inform", "DER", "-in", "signature", "-content", "manifest.json", "-CAfile", "authority.pem", "-purpose", "any", "-attime", String(Math.floor(Date.now() / 1000)), "-out", "verified"], { cwd: folder, stdio: "pipe" });
    expect(readFileSync(path.join(folder, "verified"))).toEqual(files.get("manifest.json"));
  });

  it("carries Apple's published G4 intermediate", () => {
    const g4 = forge.pki.certificateFromPem(APPLE_WWDR_G4_PEM);
    expect(g4.subject.getField("OU").value).toBe("G4");
  });
});

describe("Google Wallet save link (#267)", () => {
  it("signs the ticket, with only the check-in code in the barcode, in a link short enough to follow", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const url = buildGoogleSaveUrl(details, { issuerId: "3388000000000000000", clientEmail: "wallet@example.iam.gserviceaccount.com", privateKeyPem: privateKey }, now);
    const jwt = url.replace("https://pay.google.com/gp/v/save/", "");
    const [header, body, signature] = jwt.split(".");
    expect(createVerify("RSA-SHA256").update(`${header}.${body}`).verify(publicKey, signature!, "base64url")).toBe(true);
    const claims = JSON.parse(Buffer.from(body!, "base64url").toString("utf8"));
    expect(claims).toMatchObject({ aud: "google", typ: "savetowallet" });
    const [ticket] = claims.payload.eventTicketObjects;
    expect(ticket.barcode).toEqual({ type: "QR_CODE", value: details.token });
    expect(ticket.classId).toBe(claims.payload.eventTicketClasses[0].id);

    const long = buildGoogleSaveUrl(
      { ...details, attendeeName: "A".repeat(60), eventName: "E".repeat(100), location: "L".repeat(300) },
      { issuerId: "3388000000000000000", clientEmail: "wallet-passes-service@imsda-events-production.iam.gserviceaccount.com", privateKeyPem: privateKey },
      now,
    );
    expect(long.replace("https://pay.google.com/gp/v/save/", "").length).toBeLessThanOrEqual(1800);
  });

  it("gives a changed name, date or event a new ID, so Google does not show the old one", () => {
    const ids = (value: WalletPassDetails) => {
      const payload = googleSavePayload(value, "1");
      return [payload.eventTicketClasses[0]!.id, payload.eventTicketObjects[0]!.id];
    };
    expect(ids({ ...details, attendeeName: "Other Person" })[1]).not.toBe(ids(details)[1]);
    expect(ids({ ...details, endsAt: new Date("2027-06-09T00:00:00Z") })[1]).not.toBe(ids(details)[1]);
    expect(ids({ ...details, eventName: "Renamed" })[0]).not.toBe(ids(details)[0]);
  });
});
