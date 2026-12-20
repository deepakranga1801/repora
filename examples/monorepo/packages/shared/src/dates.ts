export function isOverdue(due: string): boolean { return new Date(due).getTime() < Date.now(); }
export function formatDue(due: string): string { return new Date(due).toDateString(); }
