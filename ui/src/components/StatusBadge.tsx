import type { Status } from '../data';

export function StatusBadge({ status, label }: { status: Status; label: string }) {
  return <span class={`badge badge-${status}`}>{label}</span>;
}
