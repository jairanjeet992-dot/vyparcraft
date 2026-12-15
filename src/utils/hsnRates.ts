/*
 * Curated HSN / SAC -> GST rate lookup (ported from MIT Free-GST-Billing-Software).
 * Lookup order: exact match -> 6-digit prefix -> 4-digit prefix.
 */

export interface HsnRateEntry {
  rate: number;
  label: string;
}

export const UTGST_STATE_CODES = new Set(['04', '26', '31', '35', '38']);

export function isUtgstState(stateCode: string): boolean {
  return UTGST_STATE_CODES.has(stateCode);
}

export const HSN_RATES: Record<string, HsnRateEntry> = {
  // Food & Grocery (0% or 5%)
  '0401': { rate: 0, label: 'Fresh milk' },
  '0701': { rate: 0, label: 'Potatoes, fresh' },
  '0702': { rate: 0, label: 'Tomatoes, fresh' },
  '0713': { rate: 0, label: 'Dried leguminous vegetables' },
  '0801': { rate: 5, label: 'Coconuts, brazil nuts, cashew nuts' },
  '0802': { rate: 12, label: 'Other nuts (almonds, walnuts, pistachio)' },
  '0901': { rate: 5, label: 'Coffee, not roasted' },
  '0902': { rate: 5, label: 'Tea, packed' },
  '1006': { rate: 0, label: 'Rice, unbranded' },
  '1101': { rate: 0, label: 'Wheat flour (unbranded)' },
  '1701': { rate: 5, label: 'Cane / beet sugar' },
  '1704': { rate: 18, label: 'Confectionery, no cocoa' },
  '1806': { rate: 18, label: 'Chocolate & cocoa products' },
  '1905': { rate: 18, label: 'Bread, pastry, cakes, biscuits' },
  '2201': { rate: 18, label: 'Waters (mineral / aerated, no added sugar)' },
  '2202': { rate: 28, label: 'Waters with added sugar / aerated drinks' },

  // Textiles & Apparel (5% / 12%)
  '5205': { rate: 5, label: 'Cotton yarn' },
  '5208': { rate: 5, label: 'Cotton fabric' },
  '6109': { rate: 5, label: 'T-shirts, singlets, tank tops (< Rs.1000)' },
  '6110': { rate: 5, label: 'Sweaters, pullovers (< Rs.1000)' },
  '6203': { rate: 5, label: "Men's suits, jackets, trousers (< Rs.1000)" },
  '6204': { rate: 5, label: "Women's suits, dresses (< Rs.1000)" },
  '6205': { rate: 5, label: "Men's shirts (< Rs.1000)" },
  '6206': { rate: 5, label: "Women's blouses, shirts (< Rs.1000)" },
  '6403': { rate: 5, label: 'Footwear (< Rs.1000)' },

  // Paper, Books, Stationery (0% / 12% / 18%)
  '4801': { rate: 12, label: 'Newsprint' },
  '4802': { rate: 12, label: 'Uncoated paper' },
  '4820': { rate: 18, label: 'Registers, notebooks, letter pads' },
  '4901': { rate: 0, label: 'Printed books, brochures, leaflets' },
  '4907': { rate: 12, label: 'Postage stamps' },
  '4909': { rate: 12, label: 'Printed cards (birthday, greeting)' },
  '4911': { rate: 12, label: 'Printed matter, other' },
  '9608': { rate: 18, label: 'Ballpoint pens, felt-tip, markers' },
  '9609': { rate: 18, label: 'Pencils, crayons, chalks' },

  // IT / Electronics / Software media (18% / 28%)
  '8443': { rate: 18, label: 'Printers, POS thermal printers & cartridges' },
  '8471': { rate: 18, label: 'Computers, laptops, tablets' },
  '8473': { rate: 18, label: 'Parts & accessories for computers' },
  '8517': { rate: 18, label: 'Mobile phones, landline phones' },
  '8523': { rate: 18, label: 'Recorded media (CDs, DVDs, memory cards)' },
  '8528': { rate: 28, label: 'TVs, monitors, projectors' },
  '8536': { rate: 18, label: 'Electrical apparatus (switches, plugs)' },
  '8544': { rate: 18, label: 'Insulated wires & cables' },
  '9004': { rate: 12, label: 'Spectacles, goggles' },

  // Furniture, hardware, building (12% / 18% / 28%)
  '7308': { rate: 18, label: 'Structures of iron / steel' },
  '7318': { rate: 18, label: 'Screws, bolts, nuts, washers' },
  '9401': { rate: 18, label: 'Seats (chairs, sofas)' },
  '9403': { rate: 18, label: 'Other furniture (tables, cabinets)' },
  '9405': { rate: 12, label: 'Lamps, lighting fittings' },
  '6810': { rate: 18, label: 'Cement / concrete / stone articles' },
  '6907': { rate: 18, label: 'Ceramic tiles, mosaic cubes' },
  '2523': { rate: 28, label: 'Portland cement' },

  // Health, cosmetics, cleaning (12% / 18%)
  '3004': { rate: 12, label: 'Medicaments, packed for retail' },
  '3005': { rate: 12, label: 'Wadding, gauze, bandages' },
  '3305': { rate: 18, label: 'Hair care preparations (shampoo, oils)' },
  '3401': { rate: 18, label: 'Soap, toilet preparations' },
  '3402': { rate: 18, label: 'Detergents, cleaning preparations' },

  // Automotive (28%)
  '8703': { rate: 28, label: 'Motor cars, station wagons (+ Cess)' },
  '8711': { rate: 28, label: 'Motorcycles, scooters' },
  '4011': { rate: 28, label: 'New pneumatic tyres' },

  // Packaging & other common (12% / 18%)
  '3923': { rate: 18, label: 'Plastic articles for packaging' },
  '4819': { rate: 12, label: 'Cartons, boxes, cases of paper' },
  '7013': { rate: 18, label: 'Glassware for table, kitchen, decoration' },
  '9615': { rate: 18, label: 'Combs, hair-slides' },
};

export const SAC_RATES: Record<string, HsnRateEntry> = {
  '9954': { rate: 18, label: 'Construction services (residential / commercial)' },
  '9963': { rate: 5, label: 'Restaurant & catering - non-AC without alcohol' },
  '9964': { rate: 5, label: 'Passenger transport - road (AC)' },
  '9965': { rate: 5, label: 'Goods transport - road (GTA)' },
  '9967': { rate: 18, label: 'Supporting services for transport' },
  '9971': { rate: 18, label: 'Financial and related services' },
  '9972': { rate: 18, label: 'Real estate services (except lease of land)' },
  '9973': { rate: 18, label: 'Leasing / rental services (industrial equipment)' },
  '9981': { rate: 18, label: 'Research and development services' },
  '9982': { rate: 18, label: 'Legal and accounting services' },
  '9983': { rate: 18, label: 'Consulting, management, technical services' },
  '998314': { rate: 18, label: 'Software development / IT services' },
  '9984': { rate: 18, label: 'Telecommunications, broadcasting services' },
  '9985': { rate: 18, label: 'Support services (BPO, HR, security)' },
  '9986': { rate: 18, label: 'Agriculture, forestry, fishing support services' },
  '9987': { rate: 18, label: 'Maintenance, repair & installation' },
  '9988': { rate: 5, label: 'Job work services (textiles, jewellery)' },
  '9989': { rate: 18, label: 'Other manufacturing services (job work)' },
  '9991': { rate: 18, label: 'Public administration services' },
  '9992': { rate: 18, label: 'Education services (private, non-recognized)' },
  '9993': { rate: 0, label: 'Human health services (exempt)' },
  '9994': { rate: 18, label: 'Sewage, waste management' },
  '9995': { rate: 18, label: 'Membership, professional bodies' },
  '9996': { rate: 18, label: 'Recreational, cultural, sporting (event mgmt, design)' },
  '9997': { rate: 18, label: 'Other services (personal care, laundry, misc)' },
  '9998': { rate: 18, label: 'Domestic services' },
};

export function suggestGstRate(hsnOrSac: string): HsnRateEntry | null {
  if (!hsnOrSac) return null;
  const clean = String(hsnOrSac).replace(/\s+/g, '').toUpperCase();
  if (!/^\d{4,8}$/.test(clean)) return null;

  const table = clean.startsWith('99') ? SAC_RATES : HSN_RATES;
  if (table[clean]) return table[clean];
  const six = clean.slice(0, 6);
  if (table[six]) return table[six];
  const four = clean.slice(0, 4);
  if (table[four]) return table[four];
  return null;
}
