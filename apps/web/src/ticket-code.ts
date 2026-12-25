const prefix = 'ticketflow:ticket:';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function ticketQr(code: string) {
  return `${prefix}${code}`;
}

export function ticketCode(value: string, qrOnly = false) {
  const input = value.trim();
  if (qrOnly && !input.startsWith(prefix)) return null;
  const code = input.startsWith(prefix) ? input.slice(prefix.length) : input;
  return uuid.test(code) ? code : null;
}
