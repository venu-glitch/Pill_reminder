/**
 * Compliance & Safety Guardrails for PillLoop templates and campaigns.
 * 1. Utility reminders can NEVER contain offer/promotional wording.
 * 2. Marketing messages can NEVER contain Rx medicine names or cure/miracle claims.
 * 3. NO template or auto-reply may contain medical advice or dosing changes.
 * 4. Max 3 buttons per WhatsApp message.
 */

const OFFER_PATTERNS = [
  /\b\d+\s*%\s*off\b/i,
  /\bdiscount\b/i,
  /\bpromo(?:tion)?\b/i,
  /\boffer\b/i,
  /\bsale\b/i,
  /\bcashback\b/i,
  /\bcoupon\b/i,
  /\bbuy\s*1\s*get\s*1\b/i,
  /\bflat\s*off\b/i,
  /\bfree\s+gift\b/i,
  /\bdeal\b/i,
];

const CURE_CLAIM_PATTERNS = [
  /\bcure[sd]?\b/i,
  /\bmiracle\b/i,
  /\b100%\s*(?:effective|safe|cure|guaranteed)\b/i,
  /\bguaranteed\s+(?:results?|recovery|cure)\b/i,
  /\bheals?\s+(?:diabetes|cancer|bp|hypertension|heart)\b/i,
];

const MEDICAL_ADVICE_PATTERNS = [
  /\bdouble\s+(?:your\s+)?dose\b/i,
  /\bincrease\s+(?:your\s+)?dose\b/i,
  /\breduce\s+(?:your\s+)?dose\b/i,
  /\bskip\s+(?:your\s+)?tablet\b/i,
  /\bstop\s+taking\s+(?:your\s+)?medicine\b/i,
  /\btake\s+two\s+pills\s+instead\b/i,
  /\bdiagnos(?:is|e)\b/i,
];

const COMMON_RX_NAMES = [
  "metformin",
  "amlodipine",
  "atorvastatin",
  "telmisartan",
  "thyroxine",
  "glimepiride",
  "pantoprazole",
  "rosuvastatin",
  "losartan",
  "insulin",
  "amoxicillin",
  "azithromycin",
  "clopidogrel",
  "warfarin",
];

export interface GuardrailResult {
  passed: boolean;
  violations: string[];
}

export function validateTemplateGuardrails(input: {
  category: "utility" | "marketing";
  body: string;
  buttons?: unknown[];
  tenantRxNames?: string[];
}): GuardrailResult {
  const violations: string[] = [];
  const text = input.body || "";

  if (input.buttons && input.buttons.length > 3) {
    violations.push("WhatsApp messages may contain at most 3 buttons");
  }

  // Rule: Zero medical advice in any template
  for (const pat of MEDICAL_ADVICE_PATTERNS) {
    if (pat.test(text)) {
      violations.push(`Medical advice language blocked (${pat.source})`);
    }
  }

  // Rule: Utility templates can NEVER contain offer/discount words
  if (input.category === "utility") {
    for (const pat of OFFER_PATTERNS) {
      if (pat.test(text)) {
        violations.push(`Promotional/offer wording blocked in utility template (${pat.source})`);
      }
    }
  }

  // Rule: Marketing templates can NEVER contain cure claims or Rx medicine names
  if (input.category === "marketing") {
    for (const pat of CURE_CLAIM_PATTERNS) {
      if (pat.test(text)) {
        violations.push(`Cure/miracle claim blocked in marketing message (${pat.source})`);
      }
    }
    const rxList = [
      ...COMMON_RX_NAMES,
      ...(input.tenantRxNames || []).map((n) => n.toLowerCase().split(" ")[0]),
    ];
    const lowerText = text.toLowerCase();
    for (const rx of new Set(rxList)) {
      if (rx.length >= 4 && new RegExp(`\\b${rx.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(lowerText)) {
        violations.push(`Rx medicine name '${rx}' blocked in marketing message`);
      }
    }
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}
