import type { formatTranslation as FormatTranslation } from "./format-catalogs";
import type { TranslatedLocale } from "./locale";
import { messages as en } from "./messages/en/format";

export type FormatCatalog = NonNullable<ReturnType<typeof FormatTranslation>>;

const loaded = new Map<TranslatedLocale, FormatCatalog>([["en", en]]);

export const formatTranslation: typeof FormatTranslation = (locale) => loaded.get(locale);

export function addFormatCatalog(locale: TranslatedLocale, catalog: FormatCatalog): void {
  loaded.set(locale, catalog);
}
