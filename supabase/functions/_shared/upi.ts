// UPI deep link for a dynamic QR with the exact amount (PRD RP-4).
// Format: upi://pay?pa=<vpa>&pn=<name>&am=<rupees.paise>&cu=INR&tn=<note>

export interface UpiParams {
  vpa: string;
  name: string;
  amountPaise: number;
  note?: string;
}

const VPA_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;

export function isValidVpa(vpa: string): boolean {
  return VPA_RE.test(vpa);
}

export function buildUpiUri({ vpa, name, amountPaise, note }: UpiParams): string {
  if (!isValidVpa(vpa)) throw new Error(`Invalid UPI VPA: ${vpa}`);
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new Error(`UPI amount must be a positive whole number of paise, got ${amountPaise}`);
  }
  const am = (amountPaise / 100).toFixed(2);
  const params = [
    ['pa', vpa],
    ['pn', name],
    ['am', am],
    ['cu', 'INR'],
    ...(note ? [['tn', note]] : []),
  ];
  return 'upi://pay?' + params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}
