import QRCode from "qrcode";

/**
 * The QR code for a wristband as an inline SVG image. Plain black on white
 * with a one-module quiet zone: the label is only 0.5in tall, so the code
 * prints at about 0.4in and needs the most contrast it can get. Error
 * correction M keeps the code small enough to scan at that size.
 */
export async function renderWristbandQrDataUri(payload: string) {
  const svg = await QRCode.toString(payload, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 1,
    color: { dark: "#000000ff", light: "#ffffffff" },
  });
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
