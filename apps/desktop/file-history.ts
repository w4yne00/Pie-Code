export function formatHistorySize(bytes: number, locale: string) {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
  const amount = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(bytes / 1024 ** unit);
  return `${amount} ${["B", "KiB", "MiB", "GiB", "TiB"][unit]}`;
}
