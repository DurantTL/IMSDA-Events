"use client";

import { createContext } from "react";

/**
 * The words of the few shared parts that public registration also draws (#2057). `PageLanguage` fills it on a translated
 * page; with none, each part shows its own English. It imports no message files, so those stay out of other bundles.
 */
export const SharedWordsContext = createContext<{ backToEvents: string; comingSoon: string } | null>(null);
