import { STATUS_LABEL, type Status } from '../data';

export function StatusBadge({ status }: { status: Status }) {
  return <span class={`badge badge-${status}`}>{STATUS_LABEL[status]}</span>;
}
