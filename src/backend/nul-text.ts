export const WITHOUT_NUL_SOURCE = `const NUL = String.fromCharCode(0);
const withoutNul = (value) => {
  if (typeof value === "string") return value.includes(NUL) ? value.replaceAll(NUL, "") : value;
  if (Array.isArray(value)) {
    const items = value.map(withoutNul);
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const entries = Object.entries(value);
  const cleaned = entries.map(([key, item]) => [withoutNul(key), withoutNul(item)]);
  return cleaned.some(([key, item], index) => key !== entries[index][0] || item !== entries[index][1])
    ? Object.fromEntries(cleaned)
    : value;
};
`;
