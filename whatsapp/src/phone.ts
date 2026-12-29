/** "+39 333 123-4567" → "393331234567"; undefined when it cannot be a phone number. */
export function phoneDigits(value: string | undefined | null): string | undefined {
  if (typeof value !== "string" || !/^\+?[\d ().-]+$/.test(value.trim())) return undefined;

  const digits = value.trim().replace(/^00/, "").replace(/[^\d]/g, "");
  return digits.length >= 8 && digits.length <= 15 ? digits : undefined;
}

export function phoneJid(digits: string): string {
  return `${digits}@s.whatsapp.net`;
}

export function phoneList(value: string | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .split(/[,;\n]/)
      .map((entry) => phoneDigits(entry.trim()))
      .filter((entry): entry is string => Boolean(entry)),
  );
}
