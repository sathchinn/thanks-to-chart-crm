"use client";
// Drop-in for next/navigation's useRouter: inside the TTC shell (/ttc/*), links to the shared CRM modules
// stay inside TTC instead of dropping the user into the legacy shell. Outside /ttc it is a pass-through.
import { usePathname, useRouter } from "next/navigation";
import { useMemo } from "react";
import { ttcHref } from "./ttc-href";

export function useAppRouter() {
  const router = useRouter();
  const inTtc = (usePathname() ?? "").startsWith("/ttc");
  return useMemo(() => ({
    ...router,
    push: (h: string, o?: Parameters<typeof router.push>[1]) => router.push(ttcHref(h, inTtc), o),
    replace: (h: string, o?: Parameters<typeof router.replace>[1]) => router.replace(ttcHref(h, inTtc), o),
  }), [router, inTtc]);
}
