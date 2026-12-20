export function formatNumber(n: number): string { return new Intl.NumberFormat().format(n); }
export function formatCurrency(n: number): string { return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(n); }
export function formatDate(iso: string): string { return new Date(iso).toLocaleDateString(); }
export function unusedHelper(): string { return 'never imported'; }
