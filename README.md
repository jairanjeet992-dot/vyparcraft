<div align="center">

# 🧾 VyparCraft — Free GST Billing, Accounting & CA Automation Software for India (Tally Alternative, Offline)

### Dukaan ka hisaab, accountant ki speed — bina subscription ke.

**VyparCraft ek free, open-source GST billing software aur accounting software hai,
jo khaas Indian businesses, accountants aur CAs ke liye banaya gaya hai.**
Ye ek **offline Tally alternative** hai — invoice software, stock/inventory, GSTR-1
aur GSTR-3B reports, GST reconciliation (GSTR-2A / 2B / IMS), bank statement import (PDF/Excel/CSV, column mapping ke saath), bill photo OCR, Tally direct push aur CA practice tools
(multi-client dashboard, due-date calendar, 26AS/AIS match) — sab ek hi app me,
bina monthly subscription ke. Munim ya Vyapar jaisa cloud billing software chahiye
lekin data apne computer par rakhna hai, to VyparCraft wahi kaam offline karta hai.

**[⬇️ Download VyparCraft (Windows .exe / Linux) — GitHub Releases](https://github.com/jairanjeet992-dot/vyparcraft/releases/latest)**

Offline-first · Data aapke apne computer par · Koi monthly fees nahi

[![CI](https://github.com/jairanjeet992-dot/vyparcraft/actions/workflows/ci.yml/badge.svg)](https://github.com/jairanjeet992-dot/vyparcraft/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Tests-299%20passing-brightgreen)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](package.json)
[![Offline SQLite](https://img.shields.io/badge/Database-Offline%20SQLite-003B57?logo=sqlite&logoColor=white)](server/db.ts)

</div>

---

## VyparCraft kya hai?

VyparCraft ek **free aur open-source** accounting software hai jo khaas taur par Indian
**dukaandaar, accountant aur CA** ke roz ke kaam ke liye banaya gaya hai — GST billing,
stock, bank statement import, GST reconciliation (2A/2B/IMS), Tally connection aur
client-work automation, sab ek hi app me.

Sabse badi baat: **aapka data aapke paas rehta hai.** Koi cloud subscription nahi,
koi OTP/login ki deewaar nahi — software aapke computer par chalta hai aur data ek
local SQLite file (`vyparcraft.db`) me save hota hai. Internet band ho, tab bhi billing chalegi.

## ⬇️ Download — Tally ki tarah install karo, npm ki zaroorat nahi

**[👉 Latest version download karo (GitHub Releases)](https://github.com/jairanjeet992-dot/vyparcraft/releases/latest)**

| Computer | File | Kaise install karein |
|---|---|---|
| **Windows** | `VyparCraft.Setup.x.x.x.exe` | Download karke double-click karo, Next-Next-Finish. Desktop par VyparCraft ka icon ban jayega |
| **Linux** | `VyparCraft-x.x.x.AppImage` | Download karke file ko executable banao (`chmod +x`) aur double-click karo |

Pehli baar khulne par:

- App khud apna local server start karta hai — **Node.js, npm ya koi command chalane ki zaroorat nahi**
- Aapka data aapke user folder me safe rehta hai (Windows: `%APPDATA%\VyparCraft\vyparcraft.db`) — app update/uninstall karne par bhi data nahi udta
- Pehli baar khulne par **Apni Company Banao** screen aayegi (koi sample data apne aap load nahi hota; try karna ho to Settings → **Demo data load karo**)
- Windows SmartScreen "unknown publisher" warning de sakta hai (app abhi code-signed nahi hai) — **More info → Run anyway** dabao

> Developer ke liye neeche "Source se chalana" wala tareeka hai, aur installer khud banane ke liye `npm run dist`.

## Kyun VyparCraft? — Honest Comparison

Market ke mashhoor software se seedhi tulna (keemat December 2026 ke aas-paas ki listed price, GST alag):

| | **VyparCraft** | Munim | Vyapar | TaxOne | TallyPrime |
|---|---|---|---|---|---|
| **Keemat** | **Free (MIT open-source)** | ₹3,599/saal billing + ₹5,999/saal GST filing alag | ₹4,399/saal | ~₹14,000/saal | ₹22,500 one-time |
| **Data kahan?** | Aapke computer par, offline | Cloud (unke server par) | Cloud + desktop sync | Cloud | Apne computer par |
| **GST billing + stock** | ✅ | ✅ | ✅ | ❌ (CA tool hai) | ✅ |
| **Bank statement import (PDF/Excel/CSV)** | ✅ PDF/Excel/CSV, mapping yaad rakhta hai | Bank recon hai | Basic | ✅ | Bank recon hai |
| **GST recon 2A/2B/IMS** | ✅ IMS accept/reject suggestion ke saath | ✅ (GST plan me) | Basic | ✅ | ✅ |
| **Bill photo OCR** | ✅ Review screen ke saath | ✅ AI credits par | ❌ | ✅ | ❌ |
| **Tally connection** | ✅ XML + direct push | Import | Export | ✅ Direct push | — (khud Tally hai) |
| **CA tools (multi-client, due dates, notice)** | ✅ | Kuchh | ❌ | ✅ | ❌ |
| **26AS/AIS match, cash warnings** | ✅ | ❌ | ❌ | Kuchh | ❌ |
| **Per-company rule ON/OFF** (e-invoice, composition…) | ✅ Backend-enforced | ❌ | ❌ | ❌ | Kuchh |
| **GST filing seedha portal par** | ❌ Sirf summary JSON milta hai (portal-upload wala GSTR JSON nahi); filing portal par khud bharni hogi | ✅ | ✅ | ✅ | ✅ |
| **Mobile app** | ❌ Abhi nahi (roadmap me hai) | ✅ | ✅ | ✅ | ❌ |

**Seedha matlab:** Roz ke accountant kaam — bank statement, GST recon, bill import,
Tally push, client due-dates — me VyparCraft paid software ki takkar ka hai, kuch jagah
aage bhi, aur keemat **zero** hai. Jahan hum peeche hain (portal filing, mobile app),
wo neeche [Roadmap](#roadmap) me saaf likha hai — koi jhootha daava nahi.

## Kiske liye hai?

- 🏪 **Dukaandaar / Trader** — GST bill, stock, udhaar, thermal print, bina subscription
- 🧮 **Accountant** — bank statement import, GST recon, Tally push, month-end checklist
- 👔 **CA / Tax Consultant** — multi-client dashboard, due-date calendar, document
  collection, notice tracker, 26AS match
- 💻 **Developer** — open-source hai, fork karke apne hisaab se badlo

## Features

### 🧾 Billing & GST
- Sale/Purchase invoice, credit/debit note, estimate, order, challan, recurring invoice
- CGST/SGST/IGST auto, composition scheme, cess, round-off
- Sabhi 36 states/UT ke GST state codes (Assam, North-East states, Jharkhand, Chhattisgarh samet) aur GSTIN checksum validation
- RCM purchase par **self-invoice document** banta hai (RCMDOM = unregistered supplier, RCMIMP = import of services); 1 Jan 2027 se turnover ₹5cr se zyada walo ke liye us par **IRN mandatory** hai (Notification 04/2026-CT) — IRP JSON (schema 1.2) export + manual IRN save hota hai, 30-din (Rule 47A) deadline warning ke saath. RCM liability/ITC ki alag posting aur TDS/TCS abhi note-only hain
- **1 Jan 2027 changes:** e-way bill number 12 ya **14 digit**, consolidated 10 ya **11 digit** dono accept hote hain (GSTN Advisory 687); apni videshi office ko service ab export ho sakti hai (IGST Amendment 2026); GSTR-7A Table 7 invoice-wise working banti hai. MP ke liye alag se koi 1 Jan change nahi hai — central rules hi laagu hain
- POS billing + 58mm/80mm thermal print, UPI QR ke saath invoice print
- E-invoice **JSON export** (IRP format) + manual IRN entry — koi nakli IRN nahi banta
- GSTR-1 / 3B / 4 / 9 summary taiyaar, **summary JSON** export (ye GST portal par upload hone wala JSON nahi hai), filing se pehle error checks — portal par filing khud karni hogi
- Advance receipt invoice se auto-adjust hoti hai; GSTR-1 Table 11 advance received/adjusted summary me aata hai
- Credit note ki 30-Nov time limit (s.34(2)), composition limit/inter-state rok, e-invoice ₹5cr mandatory warning, HSN 4/6-digit rule, B2C(L) ₹1 lakh — filing checks me flag hote hain
- **Seema:** time-of-supply (services advance par tax timing), RCM liability/ITC posting, export LUT/shipping-bill aur place-of-supply ke s.12/13 rules abhi nahi hain — POS state code khud sahi bharna hoga

### 🔍 GST Reconciliation (2A / 2B / IMS)
- Portal file (JSON/Excel/CSV, koi bhi column layout) vs books — auto matching
- Matched / mismatch / missing / duplicate saaf-saaf, ITC at-risk dashboard
- **IMS mode:** accept / reject / pending suggestion wajah ke saath (portal par change khud karna hota hai)
- Vendor-wise report, Excel export, vendor ko mismatch email (apne SMTP se)

### 🏦 Bank Statement Import — PDF/Excel/CSV, column mapping ke saath
- PDF / Excel / CSV / TSV — password wali PDF bhi (password save nahi hota)
- Column auto-detect; pehli baar mapping confirm karo, **us bank ka format yaad reh jata hai**
- Date ke alag style, debit/credit alag ya ek column me Dr/Cr, balance ho ya na ho
- Narration se party pehchanna (UPI/NEFT/IMPS), ledger suggestion, duplicate flag
- **Review ke bina entry kabhi post nahi hoti** — pehle dekho, phir confirm karo

### 📷 Bill Import & OCR
- Purchase/sales register Excel/CSV import, mapping memory ke saath
- Bill photo OCR (Windows OCR / tesseract.js) → editable review screen
- Text-PDF bill aur e-invoice QR se data nikalna
- Galat padhe to khaali chhodta hai + warning — **data guess kabhi nahi karta**

### 🔗 Tally & E-Commerce
- Tally XML export/import (masters + vouchers)
- **Tally direct push** — TallyPrime khula ho to entry seedha Tally me, duplicate-protection push log ke saath (already pushed voucher dobara nahi jata; fail hua voucher naam aur wajah ke saath dikhta hai)
- E-commerce settlement sheet import — Amazon / Flipkart / Meesho **style** sheets ke liye generic column mapping hai (platform ka official auto-format nahi); pehli baar column mapping confirm karni padti hai

### 👔 CA Practice Tools
- Multi-client dashboard, due-date calendar (GSTR-1/3B, TDS, advance tax…)
- Document checklist + WhatsApp reminder **manual** hai — message taiyaar milta hai, Send aapko khud dabana padta hai; auto-send nahi hota
- GSTR validation checks, notice tracker

### 🛡️ Smart Checks
- 26AS / AIS import aur books ke TDS se match
- Bade cash transaction warnings (269ST / 40A(3) / 194N), cheque bounce list
- Month-end checklist — kya baki hai, ek screen par

### ⚙️ Per-Company Settings
- Har company ke apne rule: regular/composition/unregistered, e-invoice ON/OFF,
  e-way bill — backend me enforce hote hain, sirf dikhawa nahi (TDS/TCS/RCM settings note-only hain, upar dekho)
- Multi-firm, batch/expiry/serial stock, godown, barcode labels
- **Backup/restore:** full company backup JSON; restore merge hai (deleted data wapas, duplicate nahi; backup ke baad edit hui row purani value par wapas nahi jati)
- **Journal + contra voucher** (salary accrual jaise), cheque bounce par linked payment auto-reverse, audit trail band nahi ho sakta (MCA rule)
- Trial balance / P&L / balance sheet opening balances (bank/cash/stock/party) ke saath milte hain — plug figure nahi, gap ho to difference saaf dikhta hai
- **Login / multi-user abhi nahi hai** — ye ek local, single-user app hai; staff-wise permission ya alag-alag login nahi milta

## Source se chalana (sirf developer ke liye)

Aam user ke liye upar wala **Download** wala tareeka hai — ye wala sirf code
badalne walo ke liye hai.

**Zaroorat:** [Node.js 22.13+](https://nodejs.org) (built-in SQLite ke liye)

```bash
git clone https://github.com/jairanjeet992-dot/vyparcraft.git
cd vyparcraft
npm install
npm run dev
```

Phir browser me kholo: **http://localhost:5173**
(API server `http://127.0.0.1:4000` par chalta hai — sirf aapke computer ke liye, internet par nahi.)

| Command | Kaam |
|---|---|
| `npm run dev` | App chalao (API + web dono) |
| `npm test` | 299 tests chalao |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Production build (`dist/`) |
| `npm run electron` | Desktop app chala kar dekho |
| `npm run dist:win` | Windows installer (`.exe`) banao |
| `npm run dist:linux` | Linux AppImage banao |

## Tech Stack

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, Lucide icons
- **Backend:** Express 5, Node.js built-in SQLite (`node:sqlite`, WAL mode)
- **Desktop:** Electron shell (`electron/`) — Windows desktop app ke liye
- **OCR:** Windows built-in OCR / tesseract.js

## Roadmap

Sach ye hai ki kuch cheezein abhi nahi hain — ye ban rahi hain:

- [ ] **Login + multi-user** (staff permission ke saath)
- [ ] **Mobile-friendly version / app**
- [ ] **GST filing seedha portal par** (GSP account lagega — e-invoice auto-sync bhi wahi se)
- [ ] **WhatsApp auto-send** (official WhatsApp Business API lagega, per-message charge hota hai)
- [ ] **Cloud/hosted version** (login + cloud database ke baad hi surakshit hoga)
- [ ] Bank feed auto-import

> ⚠️ **Note:** Abhi ye software local/offline chalane ke liye hai. Login/auth ke bina
> ise seedha internet par mat daalna. Import ki gayi entry aur tax figure hamesha
> review karke post/file karein, aur statutory filing apne CA se verify karein.

## License

[MIT License](LICENSE) — free hai, istemal karo, badlo, baanto. Bas license note saath rakho.

VyparCraft ek independent open-source project hai; kisi commercial accounting/GST
software company se iska koi sambandh nahi hai. Settings se optional load hone wali
sample company/GSTIN sirf test ke liye nakli data hai.

---

<div align="center">

**VyparCraft** — hisaab aasan, data aapka, keemat zero. 🧾

</div>
