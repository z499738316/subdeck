export function isTargetRangeInvalid(value: string): boolean {
  const number = Number(value);
  return !(Number.isInteger(number) && number >= 1 && number <= 100);
}
