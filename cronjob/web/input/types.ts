export interface Cronjob {
  id: string;
  name: string;
  cronExpression: string;
  prompt: string;
  timezone: string;
  preferredOutputChannel?: string;
  status: "active" | "suspended";
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  lastError?: string;
}

export interface NewCronjob {
  name: string;
  cronExpression: string;
  prompt: string;
  timezone?: string;
  preferredOutputChannel?: string;
}

export interface CronActions {
  refresh(): Promise<CronData>;
  add(options: NewCronjob): Promise<CronData>;
  update(idOrName: string, changes: NewCronjob): Promise<CronData>;
  suspend(idOrName: string): Promise<CronData>;
  resume(idOrName: string): Promise<CronData>;
  remove(idOrName: string): Promise<CronData>;
}

export interface CronData {
  channel: string;
  listening: boolean;
  activeCount: number;
  jobs: Cronjob[];
  policy: {
    defaultTimezone: string;
    preferredOutputChannel?: string;
    maxJobs: number;
    allowSeconds: boolean;
  };
  actions?: CronActions;
}
