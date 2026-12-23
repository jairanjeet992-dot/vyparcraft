import { useMemo, useState } from 'react';
import { Building2 } from 'lucide-react';
import { api } from '../api';
import type { Company, RegistrationType } from '../types';

function currentFyStart(): string {
  const now = new Date();
  const year = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return `${year}-04-01`;
}

export function FirstRunCompany({
  states,
  onCreated,
}: {
  states: Array<{ code: string; name: string }>;
  onCreated: (company: Company) => void;
}) {
  const [name, setName] = useState('');
  const [gstin, setGstin] = useState('');
  const [registrationType, setRegistrationType] = useState<RegistrationType>('regular');
  const [stateCode, setStateCode] = useState('23');
  const [fyStart, setFyStart] = useState(currentFyStart());
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const fyLabel = useMemo(() => {
    const y = Number(fyStart.slice(0, 4));
    return Number.isFinite(y) ? `FY ${y}-${String(y + 1).slice(2)}` : '';
  }, [fyStart]);

  const onGstinChange = (value: string) => {
    const clean = value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 15);
    setGstin(clean);
    const prefix = clean.slice(0, 2);
    if (states.some((s) => s.code === prefix)) setStateCode(prefix);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!name.trim()) {
      setError('Company ka naam zaroori hai.');
      return;
    }
    if (registrationType !== 'unregistered' && gstin && gstin.length !== 15) {
      setError('GSTIN 15 character ka hota hai. Sahi GSTIN dalo, ya khaali chhodo.');
      return;
    }
    setSaving(true);
    try {
      const st = states.find((s) => s.code === stateCode);
      const created = await api.createCompany({
        name: name.trim(),
        gstin: registrationType === 'unregistered' ? '' : gstin,
        state_code: stateCode,
        state_name: st?.name ?? '',
        registration_type: registrationType,
        tax_regime: registrationType === 'composition' ? 'composition' : 'regular',
        fy_start: fyStart,
        phone: phone.trim(),
        address: address.trim(),
      });
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Company nahi bani. Dobara try karo.');
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-rose-500';
  const labelCls = 'block text-xs font-semibold text-slate-700 mb-1';

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
      <form onSubmit={submit} className="bg-white rounded-2xl border border-slate-200 shadow-sm w-full max-w-lg p-7 space-y-4">
        <div className="text-center space-y-1">
          <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
            <Building2 className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Apni Company Banao</h1>
          <p className="text-xs text-slate-500">
            VyparCraft me aapka swagat hai. Pehle apni company ki detail bharo — koi sample/demo data nahi hai, hisaab
            bilkul saaf shuru hoga.
          </p>
        </div>

        <div>
          <label className={labelCls}>Company / Dukaan ka naam *</label>
          <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus placeholder="Jaise: Sharma Traders" className={inputCls} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Registration type</label>
            <select value={registrationType} onChange={(e) => setRegistrationType(e.target.value as RegistrationType)} className={inputCls}>
              <option value="regular">Regular (GST wala)</option>
              <option value="composition">Composition</option>
              <option value="unregistered">Unregistered (GST nahi hai)</option>
              <option value="sez">SEZ</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>State *</label>
            <select value={stateCode} onChange={(e) => setStateCode(e.target.value)} className={inputCls}>
              {states.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} - {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {registrationType !== 'unregistered' && (
          <div>
            <label className={labelCls}>GSTIN (optional — baad me bhi dal sakte ho)</label>
            <input
              value={gstin}
              onChange={(e) => onGstinChange(e.target.value)}
              placeholder="15 character, jaise 23ABCDE1234F1Z5"
              className={`${inputCls} uppercase tracking-wide`}
            />
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Financial year shuru {fyLabel && `(${fyLabel})`}</label>
            <input type="date" value={fyStart} onChange={(e) => setFyStart(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Phone (optional)</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Mobile number" className={inputCls} />
          </div>
        </div>

        <div>
          <label className={labelCls}>Address (optional)</label>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Dukaan / office ka address" className={inputCls} />
        </div>

        {error && <p className="text-xs font-medium text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{error}</p>}

        <button
          type="submit"
          disabled={saving}
          className="w-full bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white py-3 rounded-lg text-sm font-semibold cursor-pointer"
        >
          {saving ? 'Company ban rahi hai...' : 'Company Banao aur Shuru Karo'}
        </button>
        <p className="text-[11px] text-center text-slate-400">Data aapke computer par hi rahega. Baad me Settings se sab badal sakte ho.</p>
      </form>
    </div>
  );
}
