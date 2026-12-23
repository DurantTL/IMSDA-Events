"use client";

import Link from "next/link";
import type { ReactNode } from "react";

/**
 * A "Clear filters" link that keeps keyboard focus: the link itself goes away once the filters are cleared, so focus moves
 * to a control that stays. Without script it is an ordinary link.
 */
export function ClearFiltersLink({ children, className, focusId, href }: { children: ReactNode; className?: string; focusId: string; href: string }) {
  return (
    <Link className={className} href={href} onClick={() => document.getElementById(focusId)?.focus()} scroll={false}>
      {children}
    </Link>
  );
}
