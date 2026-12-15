/*
 * Indian Income Tax (ITR-4 Sugam / 44AD / 44ADA) & 234B/234C calculator
 * for FY 2025-26 / FY 2026-27 (Budget 2025 New Regime + Old Regime).
 */

export interface TaxSlab {
  upto: number;
  rate: number;
}

export const NEW_REGIME_SLABS: TaxSlab[] = [
  { upto: 400_000, rate: 0 },
  { upto: 800_000, rate: 0.05 },
  { upto: 1_200_000, rate: 0.10 },
  { upto: 1_600_000, rate: 0.15 },
  { upto: 2_000_000, rate: 0.20 },
  { upto: 2_400_000, rate: 0.25 },
  { upto: Infinity, rate: 0.30 },
];

export const OLD_REGIME_SLABS: TaxSlab[] = [
  { upto: 250_000, rate: 0 },
  { upto: 500_000, rate: 0.05 },
  { upto: 1_000_000, rate: 0.20 },
  { upto: Infinity, rate: 0.30 },
];

export const OLD_REGIME_SLABS_SENIOR: TaxSlab[] = [
  { upto: 300_000, rate: 0 },
  { upto: 500_000, rate: 0.05 },
  { upto: 1_000_000, rate: 0.20 },
  { upto: Infinity, rate: 0.30 },
];

export const OLD_REGIME_SLABS_SUPER_SENIOR: TaxSlab[] = [
  { upto: 500_000, rate: 0 },
  { upto: 1_000_000, rate: 0.20 },
  { upto: Infinity, rate: 0.30 },
];

export function computeSlabTax(income: number, slabs: TaxSlab[]): number {
  const taxable = Math.max(0, income);
  let prev = 0;
  let tax = 0;
  for (const s of slabs) {
    if (taxable <= prev) break;
    const slice = Math.min(taxable, s.upto) - prev;
    tax += slice * s.rate;
    prev = s.upto;
  }
  return Math.round(tax);
}

export interface ItrInput {
  scheme: '44AD' | '44ADA' | 'regular';
  digitalTurnover: number;
  cashTurnover: number;
  otherIncome: number;
  regularNetProfit?: number;
  deductions80C_80D: number;
  age: number;
  tdsTcsPaid: number;
  advanceTaxPaid: number;
  months234B?: number;
}

export interface RegimeResult {
  grossIncome: number;
  deductions: number;
  taxableIncome: number;
  slabTax: number;
  rebate87A: number;
  cess4Pct: number;
  totalTax: number;
  interest234B: number;
  interest234C: number;
  netPayable: number;
}

export interface ItrComparisonResult {
  presumptiveProfit: number;
  totalTurnover: number;
  newRegime: RegimeResult;
  oldRegime: RegimeResult;
  recommended: 'new' | 'old';
  savings: number;
}

function roundDown100(n: number): number {
  return Math.max(0, Math.floor(n / 100) * 100);
}

function computeInterest234(netTaxBeforeInterest: number, advanceTaxPaid: number, isPresumptive: boolean, months234B: number) {
  if (netTaxBeforeInterest < 10_000) {
    return { interest234B: 0, interest234C: 0 };
  }
  const shortfallB = advanceTaxPaid < 0.9 * netTaxBeforeInterest ? roundDown100(netTaxBeforeInterest - advanceTaxPaid) : 0;
  const interest234B = Math.round(shortfallB * 0.01 * Math.max(0, months234B));

  let interest234C = 0;
  if (isPresumptive) {
    // 44AD/44ADA: 100% advance tax due by March 15 -> 1% for 1 month on shortfall
    const shortfall = roundDown100(netTaxBeforeInterest - advanceTaxPaid);
    interest234C = Math.round(shortfall * 0.01);
  } else {
    // Regular quarterly installments: 15%, 45%, 75% (3 months @ 1%), 100% (1 month @ 1%)
    const q1 = roundDown100(Math.max(0, 0.15 * netTaxBeforeInterest - advanceTaxPaid * 0.15));
    const q2 = roundDown100(Math.max(0, 0.45 * netTaxBeforeInterest - advanceTaxPaid * 0.45));
    const q3 = roundDown100(Math.max(0, 0.75 * netTaxBeforeInterest - advanceTaxPaid * 0.75));
    const q4 = roundDown100(Math.max(0, netTaxBeforeInterest - advanceTaxPaid));
    interest234C = Math.round((q1 + q2 + q3) * 0.03 + q4 * 0.01);
  }
  return { interest234B, interest234C };
}

export function computeItrComparison(input: ItrInput): ItrComparisonResult {
  const totalTurnover = Math.max(0, input.digitalTurnover) + Math.max(0, input.cashTurnover);
  let presumptiveProfit = 0;
  if (input.scheme === '44AD') {
    presumptiveProfit = Math.round(input.digitalTurnover * 0.06 + input.cashTurnover * 0.08);
  } else if (input.scheme === '44ADA') {
    presumptiveProfit = Math.round(totalTurnover * 0.5);
  } else {
    presumptiveProfit = Math.max(0, Math.round(input.regularNetProfit ?? 0));
  }

  const grossIncome = presumptiveProfit + Math.max(0, input.otherIncome);
  const isPresumptive = input.scheme === '44AD' || input.scheme === '44ADA';
  const months234B = input.months234B ?? 3;

  // 1. New Regime (115BAC - no 80C/80D)
  const newTaxable = grossIncome;
  const newSlabTax = computeSlabTax(newTaxable, NEW_REGIME_SLABS);
  let newRebate = 0;
  if (newTaxable <= 1_200_000) {
    newRebate = newSlabTax;
  } else if (newTaxable - 1_200_000 < newSlabTax) {
    // Marginal relief above 12L
    newRebate = newSlabTax - (newTaxable - 1_200_000);
  }
  const newAfterRebate = Math.max(0, newSlabTax - newRebate);
  const newCess = Math.round(newAfterRebate * 0.04);
  const newTotal = newAfterRebate + newCess;
  const newNetBeforeInt = Math.max(0, newTotal - input.tdsTcsPaid);
  const newInt = computeInterest234(newNetBeforeInt, input.advanceTaxPaid, isPresumptive, months234B);
  const newPayable = Math.max(0, newNetBeforeInt + newInt.interest234B + newInt.interest234C - input.advanceTaxPaid);

  // 2. Old Regime
  const oldSlabs =
    input.age >= 80
      ? OLD_REGIME_SLABS_SUPER_SENIOR
      : input.age >= 60
        ? OLD_REGIME_SLABS_SENIOR
        : OLD_REGIME_SLABS;
  const oldDed = Math.min(grossIncome, Math.max(0, input.deductions80C_80D));
  const oldTaxable = Math.max(0, grossIncome - oldDed);
  const oldSlabTax = computeSlabTax(oldTaxable, oldSlabs);
  const oldRebate = oldTaxable <= 500_000 ? Math.min(12_500, oldSlabTax) : 0;
  const oldAfterRebate = Math.max(0, oldSlabTax - oldRebate);
  const oldCess = Math.round(oldAfterRebate * 0.04);
  const oldTotal = oldAfterRebate + oldCess;
  const oldNetBeforeInt = Math.max(0, oldTotal - input.tdsTcsPaid);
  const oldInt = computeInterest234(oldNetBeforeInt, input.advanceTaxPaid, isPresumptive, months234B);
  const oldPayable = Math.max(0, oldNetBeforeInt + oldInt.interest234B + oldInt.interest234C - input.advanceTaxPaid);

  const recommended = newPayable <= oldPayable ? 'new' : 'old';
  const savings = Math.abs(oldPayable - newPayable);

  return {
    presumptiveProfit,
    totalTurnover,
    newRegime: {
      grossIncome,
      deductions: 0,
      taxableIncome: newTaxable,
      slabTax: newSlabTax,
      rebate87A: newRebate,
      cess4Pct: newCess,
      totalTax: newTotal,
      interest234B: newInt.interest234B,
      interest234C: newInt.interest234C,
      netPayable: newPayable,
    },
    oldRegime: {
      grossIncome,
      deductions: oldDed,
      taxableIncome: oldTaxable,
      slabTax: oldSlabTax,
      rebate87A: oldRebate,
      cess4Pct: oldCess,
      totalTax: oldTotal,
      interest234B: oldInt.interest234B,
      interest234C: oldInt.interest234C,
      netPayable: oldPayable,
    },
    recommended,
    savings,
  };
}
