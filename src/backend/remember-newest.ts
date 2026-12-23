export function rememberNewest(values: Set<string>, value: string, limit: number): void {
  values.delete(value);
  values.add(value);
  for (const oldest of values) {
    if (values.size <= limit) return;
    values.delete(oldest);
  }
}
