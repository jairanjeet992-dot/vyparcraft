export type PrintDesignPreset = 'classic_red' | 'corporate_navy' | 'modern_emerald' | 'minimal_slate';
export type PrintLayoutStyle = 'classic' | 'tally' | 'landscape';

export interface PrintSettings {
  preset: PrintDesignPreset;
  layoutStyle: PrintLayoutStyle;
  defaultPrinter: 'regular' | 'thermal80' | 'thermal58';
  accentColor: string;
  marginMm: number;
  watermark: string;
  showHsn: boolean;
  showBankDetails: boolean;
  showUpiQr: boolean;
  showAddress: boolean;
  showPhone: boolean;
  showEmail: boolean;
  showGstinOnSale: boolean;
  repeatHeaderAllPages: boolean;
  feedbackQrUrl: string;
  signatureDataUrl: string;
}

export const PRINT_PRESETS: Record<PrintDesignPreset, { label: string; accentColor: string }> = {
  classic_red: { label: 'Classic Vyapar Red', accentColor: '#e11d48' },
  corporate_navy: { label: 'Corporate Navy', accentColor: '#1e3a8a' },
  modern_emerald: { label: 'Modern Emerald', accentColor: '#059669' },
  minimal_slate: { label: 'Minimal Slate', accentColor: '#334155' },
};

export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  preset: 'classic_red',
  layoutStyle: 'classic',
  defaultPrinter: 'regular',
  accentColor: '#e11d48',
  marginMm: 10,
  watermark: '',
  showHsn: true,
  showBankDetails: true,
  showUpiQr: true,
  showAddress: true,
  showPhone: true,
  showEmail: true,
  showGstinOnSale: true,
  repeatHeaderAllPages: true,
  feedbackQrUrl: '',
  signatureDataUrl: '',
};

const STORAGE_KEY = 'vyparcraft_print_settings';

export function getPrintSettings(): PrintSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PRINT_SETTINGS;
    return { ...DEFAULT_PRINT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PRINT_SETTINGS;
  }
}

export function savePrintSettings(next: PrintSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

