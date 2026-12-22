import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Link2, Unlink, X } from 'lucide-react';
import { formatINR } from '../../api';
import { cleanInvoiceNoForMatch, type ReconDoc, type ReconMode, type ReconRow } from '../../../server/gstRecon';
import { ITC_CLASS, ITC_LABEL, STATUS_CLASS, STATUS_LABEL } from './reconUtils';

interface ReconDetailModalProps {
  row: ReconRow;
  mode: ReconMode;
  allRows: ReconRow[];
  onClose: () => void;
  onAcceptSuggestion: (rowId: string) => void;
  onRejectSuggestion: (rowId: string) => void;
  onUnmatch: (rowId: string) => void;
  onManualLink: (portalRowId: string, bookRowId: string) => void;
}

function fieldValue(doc: ReconDoc | null | undefined, key: keyof ReconDoc): string {
  if (!doc) return '—';
  const v = doc[key];
  if (typeof v === 'number') return formatINR(v);
  if (typeof v === 'string' && v.trim()) return v;
  return '—';
}

export function ReconDetailModal({
  row,
  mode,
  allRows,
  onClose,
  onAcceptSuggestion,
  onRejectSuggestion,
  onUnmatch,
  onManualLink,
}: ReconDetailModalProps) {
  const [showPicker, setShowPicker] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');

  const isThreeWay = mode === '2A_vs_2B_vs_PR';
  const is2A2B = mode === '2A_vs_2B';
  const canUnmatch = Boolean(row.portal && row.books) || Boolean(is2A2B && row.gstr2a && row.gstr2b);

  const candidates = useMemo(() => {
    const needBooks = Boolean(row.portal && !row.books);
    const needPortal = Boolean(!row.portal && row.books);
    if (!needBooks && !needPortal) return [];
    const ref = row.portal ?? row.books!;
    const refInv = cleanInvoiceNoForMatch(ref.invoice_no, { clean: true, stripFy: true });

    return allRows
      .filter((other) => {
        if (other.id === row.id) return false;
        if (needBooks) return !other.portal && Boolean(other.books);
        return Boolean(other.portal) && !other.books;
      })
      .map((other) => {
        const doc = needBooks ? other.books! : other.portal!;
        let score = 0;
        if (doc.supplier_gstin && doc.supplier_gstin === ref.supplier_gstin) score += 45;
        else if (doc.supplier_gstin.slice(2, 12) && doc.supplier_gstin.slice(2, 12) === ref.supplier_gstin.slice(2, 12)) score += 30;
        const candInv = cleanInvoiceNoForMatch(doc.invoice_no, { clean: true, stripFy: true });
        if (refInv && candInv === refInv) score += 35;
        if (Math.abs(ref.taxable_value - doc.taxable_value) <= 10) score += 20;
        return { row: other, doc, score: Math.min(99, score) };
      })
      .filter(({ doc }) => {
        if (!pickerSearch.trim()) return true;
        const q = pickerSearch.toLowerCase();
        return `${doc.invoice_no} ${doc.supplier_name} ${doc.supplier_gstin}`.toLowerCase().includes(q);
      })
      .sort((a, b) => b.score - a.score);
  }, [allRows, row, pickerSearch]);

  const compareFields: Array<{ key: keyof ReconDoc; label: string; isMoney?: boolean }> = [
    { key: 'supplier_name', label: 'Supplier Name' },
    { key: 'supplier_gstin', label: 'Supplier GSTIN' },
    { key: 'recipient_gstin', label: 'Recipient GSTIN' },
    { key: 'invoice_no', label: 'Invoice / Note No.' },
    { key: 'invoice_date', label: 'Invoice Date' },
    { key: 'doc_type', label: 'Document Type' },
    { key: 'taxable_value', label: 'Taxable Value', isMoney: true },
    { key: 'cgst', label: 'CGST', isMoney: true },
    { key: 'sgst', label: 'SGST', isMoney: true },
    { key: 'igst', label: 'IGST', isMoney: true },
    { key: 'cess', label: 'Cess', isMoney: true },
    { key: 'total_tax', label: 'Total Tax', isMoney: true },
    { key: 'total_value', label: 'Invoice Value', isMoney: true },
  ];

  const colA = is2A2B ? row.gstr2a : isThreeWay ? row.gstr2a : row.portal;
  const colB = is2A2B ? row.gstr2b : isThreeWay ? row.gstr2b : null;
  const colC = is2A2B ? null : row.books;

  const isDiffField = (key: keyof ReconDoc): boolean => {
    const present = [colA, colB, colC].filter(Boolean) as ReconDoc[];
    if (present.length < 2) return false;
    const first = present[0][key];
    return present.some((d) => {
      const val = d[key];
      if (typeof first === 'number' && typeof val === 'number') return Math.abs(first - val) > 0.01;
      return String(first ?? '').trim().toUpperCase() !== String(val ?? '').trim().toUpperCase();
    });
  };

  return (
    <div
      className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Reconciliation row details"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-slate-200 sticky top-0 bg-white z-10">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-bold text-slate-900 text-base">Document Comparison</h3>
            <span className={`px-2 py-0.5 rounded-full text-xs font-semibold border ${STATUS_CLASS[row.status]}`}>
              {STATUS_LABEL[row.status]}
            </span>
            <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${ITC_CLASS[row.itc_availability]}`}>
              ITC: {ITC_LABEL[row.itc_availability]}
            </span>
            {row.is_carry_forward && (
              <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-800 text-white">
                Carry-forward · {row.age_months} mo old ({row.carry_forward_status === 'resolved' ? 'Matched now' : 'Still pending'})
              </span>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Close detail dialog" className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer">
            <X className="w-4 h-4 text-slate-600" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 text-xs text-slate-700 space-y-1">
            <p>
              <span className="font-semibold text-slate-900">Reason:</span> {row.reason}
              {row.match_score > 0 && row.status === 'suggested' && (
                <span className="ml-1 font-bold text-blue-700">({row.match_score}% similarity)</span>
              )}
            </p>
            {(row.portal?.ims_action_in_file || row.ims.action !== 'na') && (
              <div className="space-y-0.5">
                {row.portal?.ims_action_in_file && (
                  <p>
                    <span className="font-semibold text-slate-900">IMS action in file:</span>{' '}
                    <span className="capitalize font-semibold">{row.portal.ims_action_in_file}</span>
                  </p>
                )}
                {row.ims.action !== 'na' && (
                  <p>
                    <span className="font-semibold text-slate-900">IMS suggestion:</span>{' '}
                    <span className="capitalize font-semibold">
                      {row.ims.action === 'pending' ? 'Keep pending' : row.ims.action}
                    </span>{' '}
                    — {row.ims.reason}
                    {row.portal?.ims_action_in_file && row.portal.ims_action_in_file !== row.ims.action && (
                      <span className="ml-1.5 text-amber-700 font-semibold">(differs from portal file)</span>
                    )}
                  </p>
                )}
                <p className="text-[11px] text-slate-500">Suggestion only — nothing is changed automatically on the GST portal.</p>
              </div>
            )}
            {row.date_diff_days !== 0 && (
              <p>
                <span className="font-semibold text-slate-900">Date difference:</span> {Math.abs(row.date_diff_days)} day(s)
              </p>
            )}
            {row.checks.length > 0 && (
              <p className="text-rose-700 flex items-start gap-1.5 pt-0.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{row.checks.join(' · ')}</span>
              </p>
            )}
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs">
              <thead className="bg-slate-100 text-slate-600 uppercase">
                <tr>
                  <th className="px-3 py-2.5 text-left w-40">Field</th>
                  {isThreeWay ? (
                    <>
                      <th className="px-3 py-2.5 text-left">GSTR-2A</th>
                      <th className="px-3 py-2.5 text-left">GSTR-2B</th>
                      <th className="px-3 py-2.5 text-left">Purchase Register</th>
                    </>
                  ) : is2A2B ? (
                    <>
                      <th className="px-3 py-2.5 text-left">GSTR-2A</th>
                      <th className="px-3 py-2.5 text-left">GSTR-2B</th>
                    </>
                  ) : (
                    <>
                      <th className="px-3 py-2.5 text-left">Portal (2A/2B/IMS)</th>
                      <th className="px-3 py-2.5 text-left">Purchase Register (PR)</th>
                    </>
                  )}
                  <th className="px-3 py-2.5 text-right">Diff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {compareFields.map(({ key, label, isMoney }) => {
                  const diff = isDiffField(key);
                  const leftNum = (is2A2B ? colA : isThreeWay ? colB : colA)?.[key];
                  const rightNum = (is2A2B ? colB : colC)?.[key];
                  const numDiff =
                    isMoney && typeof leftNum === 'number' && typeof rightNum === 'number' ? leftNum - rightNum : null;
                  return (
                    <tr key={key} className={diff ? 'bg-amber-50/70' : ''}>
                      <td className="px-3 py-2 font-medium text-slate-600">{label}</td>
                      {isThreeWay ? (
                        <>
                          <td className="px-3 py-2 font-mono text-slate-800">{fieldValue(colA, key)}</td>
                          <td className="px-3 py-2 font-mono text-slate-800">{fieldValue(colB, key)}</td>
                          <td className="px-3 py-2 font-mono text-slate-800">{fieldValue(colC, key)}</td>
                        </>
                      ) : is2A2B ? (
                        <>
                          <td className="px-3 py-2 font-mono text-slate-800">{fieldValue(colA, key)}</td>
                          <td className="px-3 py-2 font-mono text-slate-800">{fieldValue(colB, key)}</td>
                        </>
                      ) : (
                        <>
                          <td className="px-3 py-2 font-mono text-slate-800">{fieldValue(colA, key)}</td>
                          <td className="px-3 py-2 font-mono text-slate-800">{fieldValue(colC, key)}</td>
                        </>
                      )}
                      <td className={`px-3 py-2 text-right font-mono font-semibold ${diff ? 'text-rose-700' : 'text-slate-400'}`}>
                        {numDiff !== null && Math.abs(numDiff) > 0.01 ? formatINR(numDiff) : diff ? 'Differs' : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {row.status === 'suggested' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onAcceptSuggestion(row.id);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Accept suggested match
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onRejectSuggestion(row.id);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 border border-rose-300 text-rose-700 hover:bg-rose-50 px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  <Unlink className="w-3.5 h-3.5" /> Reject suggestion
                </button>
              </>
            )}
            {canUnmatch && row.status !== 'suggested' && (
              <button
                type="button"
                onClick={() => {
                  onUnmatch(row.id);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 border border-amber-300 text-amber-800 hover:bg-amber-50 px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer"
              >
                <Unlink className="w-3.5 h-3.5" /> Unmatch pair
              </button>
            )}
            {!is2A2B && ((row.portal && !row.books) || (!row.portal && row.books)) && (
              <button
                type="button"
                onClick={() => setShowPicker(!showPicker)}
                className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" /> {showPicker ? 'Hide manual match' : 'Match manually'}
              </button>
            )}
          </div>

          {showPicker && (
            <div className="border border-blue-200 bg-blue-50/40 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-blue-900">
                  Pick a {row.portal ? 'Purchase Register' : 'Portal (2A/2B)'} document to link with {row.portal?.invoice_no || row.books?.invoice_no}
                </p>
                <input
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder="Filter invoice / vendor..."
                  className="border border-slate-300 rounded-md px-2.5 py-1 text-xs bg-white w-52"
                />
              </div>
              {candidates.length === 0 ? (
                <p className="text-xs text-slate-500 py-3 text-center">No unmatched documents available on the other side.</p>
              ) : (
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-200 bg-white rounded-md border border-slate-200">
                  {candidates.map(({ row: otherRow, doc, score }) => (
                    <div key={otherRow.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50">
                      <div>
                        <span className="font-semibold text-slate-800">{doc.invoice_no}</span>
                        <span className="text-slate-500 ml-2">{doc.invoice_date || 'no date'}</span>
                        <div className="text-[11px] text-slate-500">
                          {doc.supplier_name || '—'} · <span className="font-mono">{doc.supplier_gstin}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <div className="font-medium text-slate-800">{formatINR(doc.taxable_value)}</div>
                          <div className="text-[11px] text-slate-500">Tax: {formatINR(doc.total_tax)}</div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-semibold text-[11px]">
                          {score}%
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (row.portal) onManualLink(row.id, otherRow.id);
                            else onManualLink(otherRow.id, row.id);
                            onClose();
                          }}
                          className="bg-slate-900 hover:bg-slate-800 text-white px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer"
                        >
                          Link
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
