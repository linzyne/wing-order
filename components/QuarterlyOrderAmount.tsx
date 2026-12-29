import React, { useEffect, useState } from 'react';
import { getBusinessInfo, getRegisteredBusinessIds } from '../types';
import { loadYearlyOrderAmounts, type DailyOrderAmount } from '../services/firestoreService';

type Row = { id: string; name: string; quarters: number[]; total: number; firstDate?: string; failed?: boolean };

const toRow = (id: string, days: DailyOrderAmount[]): Row => {
  const quarters = [0, 0, 0, 0];
  let firstDate: string | undefined;
  days.forEach(d => {
    quarters[Math.floor((parseInt(d.date.slice(5, 7)) - 1) / 3)] += d.totalAmount;
    if (!firstDate || d.date < firstDate) firstDate = d.date;
  });
  return { id, name: getBusinessInfo(id)?.displayName || id, quarters, total: quarters.reduce((s, v) => s + v, 0), firstDate };
};

const won = (v: number) => (v ? v.toLocaleString() : '-');

/** 사업자별 분기 발주금액 표. 펼쳤을 때만 마운트해서 그때 한 번 읽는다. */
const QuarterlyOrderAmount: React.FC<{ year: number; businessId?: string; refreshKey?: number }> = ({ year, businessId, refreshKey }) => {
  const [rows, setRows] = useState<Row[] | null>(null);
  const currentId = businessId || '안군농원';

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    Promise.all(getRegisteredBusinessIds().map(async id => {
      try {
        return toRow(id, await loadYearlyOrderAmounts(year, id));
      } catch (e) {
        console.error(`[분기 발주금액] ${id} 읽기 실패:`, e);
        return { ...toRow(id, []), failed: true };
      }
    })).then(result => { if (!cancelled) setRows(result); });
    return () => { cancelled = true; };
  }, [year, refreshKey]);

  if (!rows) return <p className="text-xs text-zinc-500 font-bold animate-pulse">분기별 발주금액 불러오는 중...</p>;

  const sums = [0, 1, 2, 3].map(q => rows.reduce((s, r) => s + r.quarters[q], 0));
  const hasFailure = rows.some(r => r.failed);

  return (
    <div className="max-w-[760px] bg-zinc-950 border border-zinc-800 rounded-2xl p-4 overflow-x-auto">
      <h3 className="text-xs font-black text-zinc-300 mb-2">{year}년 분기별 발주금액 <span className="text-zinc-500">(원)</span></h3>
      <table className="w-full text-xs tabular-nums whitespace-nowrap">
        <thead>
          <tr className="text-zinc-500 border-b border-zinc-800">
            <th className="text-left font-bold py-1.5 pr-3">사업자</th>
            {[1, 2, 3, 4].map(q => <th key={q} className="text-right font-bold py-1.5 px-2">{q}분기</th>)}
            <th className="text-right font-bold py-1.5 pl-2">합계</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.id} className={`border-b border-zinc-900 ${r.id === currentId ? 'text-white font-black' : 'text-zinc-400'}`}>
              <td className="py-1.5 pr-3">
                {r.name}
                {r.firstDate && <span className="ml-1.5 text-[10px] font-normal text-zinc-500">{parseInt(r.firstDate.slice(5, 7))}/{parseInt(r.firstDate.slice(8))}부터</span>}
              </td>
              {r.failed
                ? <td colSpan={5} className="text-right py-1.5 text-red-400">못 읽음</td>
                : <>
                    {r.quarters.map((v, i) => <td key={i} className="text-right py-1.5 px-2">{won(v)}</td>)}
                    <td className="text-right py-1.5 pl-2">{won(r.total)}</td>
                  </>}
            </tr>
          ))}
          <tr className="text-violet-400 font-black">
            <td className="py-1.5 pr-3">합계</td>
            {sums.map((v, i) => <td key={i} className="text-right py-1.5 px-2">{won(v)}</td>)}
            <td className="text-right py-1.5 pl-2">{won(sums.reduce((s, v) => s + v, 0))}</td>
          </tr>
        </tbody>
      </table>
      <p className="text-[10px] text-zinc-500 mt-2">
        정산요약을 기록한 날만 더한 금액이에요.
        {hasFailure && <span className="text-red-400"> 못 읽은 사업자는 합계에서 빠져 있어요.</span>}
      </p>
    </div>
  );
};

export default QuarterlyOrderAmount;
