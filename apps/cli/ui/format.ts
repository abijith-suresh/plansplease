const sizeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
export const formatSize = (bytes: number) =>
  bytes < 1024
    ? `${sizeFormat.format(bytes)} B`
    : bytes < 1024 ** 2
      ? `${sizeFormat.format(bytes / 1024)} KiB`
      : bytes < 1024 ** 3
        ? `${sizeFormat.format(bytes / 1024 ** 2)} MiB`
        : `${sizeFormat.format(bytes / 1024 ** 3)} GiB`;

export const formatDays = (days: number) => `${days} day${days === 1 ? "" : "s"}`;

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "always", style: "narrow" });
const sameYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const otherYear = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
export const fullDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export const formatCreated = (timestamp: number, now: number) => {
  const elapsed = now - timestamp;
  if (elapsed < 60_000) return "Just now";
  if (elapsed < 3_600_000) return relative.format(-Math.floor(elapsed / 60_000), "minute");
  if (elapsed < 86_400_000) return relative.format(-Math.floor(elapsed / 3_600_000), "hour");
  return new Date(timestamp).getFullYear() === new Date(now).getFullYear()
    ? sameYear.format(timestamp)
    : otherYear.format(timestamp);
};
