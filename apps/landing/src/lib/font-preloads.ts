import sansCyrillic400 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-cyrillic-400-normal.woff2?url";
import sansCyrillic500 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-cyrillic-500-normal.woff2?url";
import sansLatin400 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2?url";
import sansLatin500 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2?url";
import sansLatin600 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2?url";
import sansCyrillic600 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-cyrillic-600-normal.woff2?url";
import type { Locale } from "../content/pages";

// The shared header and page titles use Sans 500 and 600. Only load
// the mono face when a label or document in the page actually uses it.
export function fontPreloads(locale: Locale, path?: string): readonly string[] {
  if (locale === "en") return [sansLatin600, sansLatin400, sansLatin500];
  const base = [sansCyrillic600, sansCyrillic400, sansLatin400];
  return path === "/" ? base : [...base, sansCyrillic500];
}
