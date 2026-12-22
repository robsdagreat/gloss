import type { StatusKind } from '../data';

/** The colour comes from the status's kind, so any board column gets a sensible one. */
export function StatusBadge({ kind, label }: { kind: StatusKind; label: string }) {
  return <span class={`badge badge-${kind}`}>{label}</span>;
}
