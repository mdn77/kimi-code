export function russianPluralRule(choice: number, choicesLength: number): number {
  const value = Math.abs(choice);
  const lastDigit = value % 10;
  const lastTwoDigits = value % 100;
  if (choicesLength === 2) return value === 1 ? 0 : 1;
  if (lastDigit === 1 && lastTwoDigits !== 11) return 1;
  if (lastDigit >= 2 && lastDigit <= 4 && (lastTwoDigits < 12 || lastTwoDigits > 14)) return 2;
  return 0;
}
