import type { IssuedWalletPass } from "@/modules/wallet/issue";

export const walletPrivateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
};

export function walletError(status: number, message: string) {
  return new Response(message, { status, headers: { ...walletPrivateHeaders, "Content-Type": "text/plain; charset=utf-8" } });
}

export function walletPassResponse(issued: IssuedWalletPass) {
  if (issued.kind === "redirect") {
    return new Response(null, { status: 302, headers: { ...walletPrivateHeaders, Location: issued.url } });
  }
  return new Response(new Uint8Array(issued.data), {
    headers: {
      ...walletPrivateHeaders,
      "Content-Type": "application/vnd.apple.pkpass",
      "Content-Disposition": "attachment; filename=\"ticket.pkpass\"",
    },
  });
}
