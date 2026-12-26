import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const baseUrl = process.env.APP_BASE_URL ?? "http://localhost:3000";
  return {
    rules: {
      userAgent: "*",
      allow: ["/$", "/events/", "/calendar"],
      disallow: [
        "/api/",
        // The calendar's filter, month and date links are unlimited; the plain page and event pages stay open.
        "/calendar?",
        "/check-in",
        "/club-forms/",
        "/club-made-forms/",
        "/communications",
        "/constituency/",
        "/documents/",
        "/embed/",
        "/event-setup",
        "/finance",
        "/forgot-password",
        "/health-records/",
        "/imports",
        "/information-forms",
        "/launch",
        "/login",
        "/more",
        "/no-access",
        "/overview",
        "/parent-signup/",
        "/quiz/",
        "/course/",
        "/people",
        "/register/",
        "/registration-builder",
        "/reset-password",
        "/select-event",
        "/sign-in",
        "/archived-events",
        "/staff",
        "/unsubscribe/",
        "/verify",
      ],
    },
    sitemap: `${baseUrl.replace(/\/$/, "")}/sitemap.xml`,
  };
}
