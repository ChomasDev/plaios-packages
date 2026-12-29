export interface Delivery {
  id: string;
  at: string;
  type: string;
  source: string;
  pending: number;
  delivered: number;
  failed: number;
}

export interface Activity {
  published: number;
  delivered: number;
  failed: number;
  recent: Delivery[];
}

export interface EventsDashboard extends Activity {
  queries: { refresh(): Promise<Activity> };
}

export function outcome({ pending, delivered, failed }: Delivery): string {
  const counts = [];

  if (delivered) counts.push(`${delivered} delivered`);

  if (failed) counts.push(`${failed} failed`);

  if (pending) counts.push(`${pending} pending`);

  return counts.join(", ") || "No subscribers";
}
