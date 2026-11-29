const cardPadding = 64;
const columnGap = 3;
export const macroRingSize = 60;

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
  // German labels and target units need more room than the English Inter text.
  const labelWidth = Math.ceil((locale.toLowerCase().startsWith("de") ? 106 : 78) * scale);
  const columns = Math.floor((contentWidth + columnGap) / (labelWidth + columnGap));
  return {
    labelWidth,
    stacked: columns < macroCount,
    separateFiber: fiberEnabled && columns === macroCount,
    rowRingSize: Math.max(macroRingSize, Math.min(contentWidth, Math.ceil(macroRingSize * scale))),
  };
}
