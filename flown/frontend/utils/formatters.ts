/**
 * Formatting utility functions
 */

/**
 * The formatter of each number of decimals, made once. `toLocaleString`
 * with options builds a new one on every call, about 30 times the cost of
 * formatting with one that exists: the replay readout formats several
 * numbers a frame, and that was a fifth of a second in every eight on a
 * phone.
 */
const numberFormats = new Map<number, Intl.NumberFormat>();

/**
 * A measurement with grouped digits, so five- and six-figure values stay
 * readable ("264,400" rather than "264400"). Every surface that prints a
 * number goes through this, so the panel, the legends, the tooltips and the
 * replay readout all group the same way. What rounds to zero has no sign: a
 * field at sea level read "-0 ft".
 *
 * @param value - The number to render
 * @param decimals - Fixed number of decimals (default: none)
 */
export function formatNumber(value: number, decimals = 0): string {
  if (!Number.isFinite(value)) return "0";
  let format = numberFormats.get(decimals);
  if (!format) {
    format = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    numberFormats.set(decimals, format);
  }
  const text = format.format(value);
  return value > 0 || /[1-9]/.test(text) ? text : text.replace("-", "");
}

/**
 * Compass track for a bearing, normalised and zero padded ("072°"). The
 * rounding comes first, so 359.6 degrees reads 000, never 360.
 * @param bearing - Bearing in degrees, any range
 */
export function formatTrack(bearing: number): string {
  const normalised = ((Math.round(bearing) % 360) + 360) % 360;
  return String(normalised).padStart(3, "0") + "°";
}

/**
 * How many decimals a figure takes that has one under ten: by what it
 * rounds to, as 9.96 is "10", not "10.0"
 */
export function decimalsUnderTen(value: number): number {
  return Math.round(value * 10) < 100 ? 1 : 0;
}

/**
 * Format a byte count into a human-readable file size (e.g., "1.1 MB")
 * @param bytes - Size in bytes
 * @returns Formatted size
 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0]!;
  // By what it rounds to: 1,048,500 bytes are "1.0 MB", not "1024 KB"
  for (let i = 1; i < units.length && Math.round(value) >= 1024; i++) {
    value /= 1024;
    unit = units[i]!;
  }
  return `${value.toFixed(decimalsUnderTen(value))} ${unit}`;
}

const regions =
  typeof Intl !== "undefined" && "DisplayNames" in Intl
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : null;

/**
 * The English name of a country by its ISO code ("DE" is "Germany"), or
 * the code where the browser has no name for it. For the statistics, Wrapped
 * and the search: here, where the app reaches it, so the two lazy bundles
 * share it without a chunk of their own (see build.js).
 */
export function countryDisplayName(code: string): string {
  try {
    return regions?.of(code) || code;
  } catch {
    return code;
  }
}

/**
 * The letters of names that are no letter and an accent, which NFD leaves
 * whole: "Łódź" is found as "lodz", "København" as "kobenhavn"
 */
const LETTERS: Readonly<Record<string, string>> = {
  ø: "o",
  æ: "ae",
  œ: "oe",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ß: "ss",
  ı: "i",
  ħ: "h",
};

/**
 * Lower case and without accents, so "Zürich" is found as "zurich". Here and
 * not with either search, of the places and of the flight list: a module
 * only two of the lazy bundles use would be a chunk of its own.
 */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[øæœłđðþßıħ]/g, (letter) => LETTERS[letter]!)
    .trim();
}
