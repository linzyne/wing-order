// 업체가 송장 엑셀 대신 메일 본문에 송장번호만 적어 보낸 회신을 읽는다.
// 예) 여수참맛: "송장번호 우체국\n\n6892113442772\n\n-----Original Message----- ..."

/** 회신 본문에서 인용된 원본 메일(우리가 보낸 발주서 본문) 앞부분만 남긴다 */
export const stripQuotedReply = (text: string): string => {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  const markers = [
    /^\s*-{2,}\s*(Original Message|원본 메시지|Forwarded message|전달된 메시지)/im,
    /^\s*-{5,}\s*$/m,
    /^\s*(From|보낸\s*사람|보낸사람)\s*:/im,
    /^\s*On .+wrote:\s*$/im,
    /^.*\d{4}.*(작성|님이 작성)\s*:?\s*$/m,
    /^\s*>/m,
  ];
  let cut = src.length;
  for (const re of markers) {
    const m = re.exec(src);
    if (m && m.index < cut) cut = m.index;
  }
  return src.slice(0, cut).trim();
};

const isPhoneDigits = (d: string) => /^050\d{8,9}$/.test(d) || /^0\d{8,10}$/.test(d);

/**
 * 본문에서 운송장번호(10~14자리, 하이픈·공백 허용)를 순서대로 중복 없이 뽑는다.
 * 전화번호(0으로 시작)·날짜(20261203)·금액(9,000)은 제외.
 */
export const extractTrackingNumbers = (text: string): string[] => {
  const body = stripQuotedReply(text);
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /(?<![\d,.])\d[\d\- ]{8,18}\d(?![\d,.])/g;
  // 서명·안내 줄의 계좌·사업자등록번호·전화·팩스는 송장번호가 아니다
  const NOT_TRACKING_LINE = /계좌|은행|예금주|사업자|등록번호|통신판매|팩스|fax|tel|전화|휴대|연락처|핸드폰|문의|주문번호|고객센터/i;
  const lines = body.split('\n').filter(l => !NOT_TRACKING_LINE.test(l) && !/\b\d{3}-\d{2}-\d{5}\b/.test(l));
  for (const m of lines.join('\n').matchAll(re)) {
    const digits = m[0].replace(/[^0-9]/g, '');
    if (digits.length < 10 || digits.length > 14) continue;
    if (isPhoneDigits(digits)) continue;
    if ((digits.length === 12 || digits.length === 14) && /^20[2-3]\d(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])([01]\d|2[0-3])[0-5]\d/.test(digits)) continue; // 202612031530 같은 날짜시간
    if (seen.has(digits)) continue;
    seen.add(digits);
    out.push(digits);
  }
  return out;
};

const COURIERS: [RegExp, string][] = [
  [/우체국|우편/, '우체국택배'],
  [/CJ|대한통운|씨제이/i, 'CJ대한통운'],
  [/한진/, '한진택배'],
  [/롯데/, '롯데택배'],
  [/로젠/, '로젠택배'],
  [/경동/, '경동택배'],
  [/대신/, '대신택배'],
  [/일양/, '일양로지스'],
];

/** 본문에 적힌 택배사 이름 (없으면 '') */
export const detectCourier = (text: string): string => {
  const body = stripQuotedReply(text);
  for (const [re, name] of COURIERS) if (re.test(body)) return name;
  return '';
};

/** 업체 설정 중 송장 파일 만들 때 보는 칸들 (PricingConfig[업체]의 일부) */
export interface BodyInvoiceVendorConfig {
  orderFormFieldMap?: string[];
  vendorInvoiceHeaders?: string[];
  vendorInvoiceFieldMap?: string[];
}

/**
 * 본문 송장번호 1개를 그 업체에 보낸 발주서 줄 전부에 채워, 업체가 엑셀로 회신한 것과 같은 모양의 시트(aoa)를 만든다.
 * - 송장 칸이 양식에 없으면 '송장번호' 칸을 붙인다 (findInvoiceTrackIdx는 못 찾으면 4번 칸을 돌려줘 주문 칸을 덮어씀 → 안 씀)
 * - 업체 송장 양식(vendorInvoiceHeaders)이 발주서와 칸 이름이 다르면(예: 매칭키 '수령인|수령인연락처1') 그 이름의 칸이
 *   없어 매칭이 0건이 된다 → 업체 양식 칸 중 우리 파일에 없는 이름은 같은 종류의 발주서 값으로 채워 덧붙인다.
 */
export const buildBodyInvoiceAoa = (
  orderHeader: any[], rows: any[][], trackingNumber: string, courier: string, cfg?: BodyInvoiceVendorConfig,
): any[][] => {
  const nfc = (v: any) => String(v ?? '').replace(/\s+/g, '').normalize('NFC');
  const header: any[] = [...orderHeader];
  let trackIdx = header.findIndex(h => /운송장|송장번호/.test(nfc(h)) || nfc(h) === '송장');
  if (trackIdx < 0) { header.push('송장번호'); trackIdx = header.length - 1; }
  let courierIdx = header.findIndex(h => /택배사|배송사/.test(nfc(h)));
  if (courierIdx < 0 && courier) { header.push('택배사'); courierIdx = header.length - 1; }
  const baseLen = header.length;

  const orderFieldMap = cfg?.orderFormFieldMap || [];
  const vHeaders = cfg?.vendorInvoiceHeaders || [];
  const vFieldMap = cfg?.vendorInvoiceFieldMap || [];
  const extra: (number | 'track')[] = [];
  vHeaders.forEach((name, j) => {
    const type = vFieldMap[j];
    if (!name || !type || type === 'empty' || header.some(h => nfc(h) === nfc(name))) return;
    const src = type === 'trackingNumber' ? 'track' : orderFieldMap.indexOf(type);
    if (src === -1) return;
    header.push(name);
    extra.push(src);
  });

  const out = rows.map(r => {
    const row = [...r].slice(0, baseLen);
    while (row.length < baseLen) row.push('');
    row[trackIdx] = trackingNumber;
    if (courierIdx >= 0 && courier) row[courierIdx] = courier;
    for (const src of extra) row.push(src === 'track' ? trackingNumber : (r[src] ?? ''));
    return row;
  });
  return [header, ...out];
};
