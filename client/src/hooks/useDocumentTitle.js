import { useEffect } from "react";
import { getPlatformName } from "@/config/branding";
import { documentTitleFor } from "@/utils/pageTitles";

/** Name the browser tab after the current page. Each layout calls this once. */
export function useDocumentTitle(pathname) {
  useEffect(() => {
    document.title = documentTitleFor(pathname, getPlatformName());
  }, [pathname]);
}
