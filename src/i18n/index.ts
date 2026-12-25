import en from "./en.json";
import hi from "./hi.json";

export type LanguagePack = typeof en;

// Launch languages (EN + HI) + architecture ready for TE/TA/MR/BN/AR/UR/ML
export const SUPPORTED_LOCALES = [
  { code: "en", label: "English", active: true },
  { code: "hi", label: "हिन्दी (Hindi)", active: true },
  { code: "te", label: "తెలుగు (Telugu)", active: false },
  { code: "ta", label: "தமிழ் (Tamil)", active: false },
  { code: "mr", label: "मराठी (Marathi)", active: false },
  { code: "bn", label: "বাংলা (Bengali)", active: false },
  { code: "ar", label: "العربية (Arabic)", active: false },
  { code: "ur", label: "اردو (Urdu)", active: false },
  { code: "ml", label: "മലയാളം (Malayalam)", active: false },
] as const;

const PACKS: Record<string, LanguagePack> = {
  en,
  hi,
};

export function getLanguagePack(locale: string): LanguagePack {
  return PACKS[locale] ?? PACKS.en;
}

export function interpolate(
  template: string,
  vars: Record<string, string | number>
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    vars[key] !== undefined ? String(vars[key]) : `{{${key}}}`
  );
}
