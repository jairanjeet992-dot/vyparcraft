import React from 'react';

/**
 * Deterministic 21x21 QR-style matrix SVG for E-Invoice IRN / UPI payment preview.
 */
export function QrMatrixSvg({ value, size = 96 }: { value: string; size?: number }) {
  const n = 21;
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const isFinder = (r: number, c: number) => {
    const inBox = (r0: number, c0: number) => r >= r0 && r < r0 + 7 && c >= c0 && c < c0 + 7;
    if (!inBox(0, 0) && !inBox(0, n - 7) && !inBox(n - 7, 0)) return null;
    const lr = r >= n - 7 ? r - (n - 7) : r;
    const lc = c >= n - 7 ? c - (n - 7) : c;
    return lr === 0 || lr === 6 || lc === 0 || lc === 6 || (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4);
  };

  const cells: React.ReactNode[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const f = isFinder(r, c);
      let dark = false;
      if (f !== null) {
        dark = f;
      } else {
        const bit = ((hash >>> ((r * n + c) % 31)) ^ (r * 7 + c * 13)) & 1;
        dark = bit === 1;
      }
      if (dark) {
        cells.push(<rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#0f172a" />);
      }
    }
  }

  return (
    <svg width={size} height={size} viewBox={`0 0 ${n} ${n}`} className="bg-white p-1 border border-slate-200 rounded">
      {cells}
    </svg>
  );
}

/**
 * Renders a crisp 1D barcode SVG from SKU/HSN text for thermal label printing.
 */
export function BarcodeSvg({ code, height = 48 }: { code: string; height?: number }) {
  const safe = code || '000000';
  const bars: Array<{ x: number; w: number }> = [];
  let x = 2;
  for (let i = 0; i < safe.length; i++) {
    const ch = safe.charCodeAt(i);
    for (let b = 0; b < 4; b++) {
      const w = ((ch >> b) & 1) === 1 ? 3 : 1.5;
      bars.push({ x, w });
      x += w + 1.5;
    }
    x += 2;
  }

  return (
    <div className="inline-flex flex-col items-center bg-white p-2 border border-slate-200 rounded">
      <svg width={Math.max(120, x + 2)} height={height} viewBox={`0 0 ${Math.max(120, x + 2)} ${height}`}>
        {bars.map((bar, idx) => (
          <rect key={idx} x={bar.x} y={2} width={bar.w} height={height - 4} fill="#0f172a" />
        ))}
      </svg>
      <span className="text-[10px] font-mono tracking-widest text-slate-700 mt-1">{safe}</span>
    </div>
  );
}
