const cardPadding = 64;
const columnGap = 3;
const macroRingSize = 60;

export function progressMacroLayout({
  width,
  fontScale,
  horizontalInset,
  locale,
  macroCount,
  fiberEnabled,
}: {
  width: number;
  fontScale: number;
  horizontalInset: number;
  locale: string;
  macroCount: number;
  fiberEnabled: boolean;
}) {
  const contentWidth = width - horizontalInset - cardPadding;
  const scale = Math.max(1, fontScale);
  const german = locale.toLowerCase().startsWith("de");
  // Keep the English column minimum at standard type. German copy needs more room as it scales.
  const labelWidth = Math.ceil(german ? 106 * scale : Math.max(78, 72 * scale));
  const columns = Math.floor((contentWidth + columnGap) / (labelWidth + columnGap));
  return {
    labelWidth,
    stacked: columns < macroCount,
    separateFiber: fiberEnabled && columns === macroCount,
    ringSize: Math.max(macroRingSize, Math.min(contentWidth, Math.ceil(macroRingSize * scale))),
  };
}
