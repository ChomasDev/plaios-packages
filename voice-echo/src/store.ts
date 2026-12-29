import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface VoiceProfile {
  print: number[];
  enrolledAt: string;
}

interface State {
  profile?: VoiceProfile;
  usage?: { day: string; seconds: number };
}

/** The voice profile and today's usage, in one private file. */
export class Store {
  private state: State;

  constructor(private readonly path: string) {
    this.state = readState(path);
  }

  get profile(): VoiceProfile | undefined {
    return this.state.profile;
  }

  set profile(profile: VoiceProfile | undefined) {
    this.save({ ...this.state, profile });
  }

  get secondsToday(): number {
    return this.state.usage?.day === today() ? this.state.usage.seconds : 0;
  }

  addSeconds(seconds: number): void {
    this.save({
      ...this.state,
      usage: { day: today(), seconds: this.secondsToday + seconds },
    });
  }

  private save(state: State): void {
    this.state = state;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(`${this.path}.part`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${this.path}.part`, this.path);
  }
}

function readState(path: string): State {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as State;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};

    throw new Error(`Cannot read ${path}: ${(error as Error).message}`);
  }
}

function today(): string {
  // Swedish dates are ISO dates, in local time.
  return new Date().toLocaleDateString("sv-SE");
}
