import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Environment } from "@plaios/core";
import { parseDotenv, updateDotenv } from "./dotenv-file.js";
import { isEnvironmentKey, isManagedKey, isReservedKey } from "./keys.js";

export { parseDotenv };

export interface EnvironmentVariableDto {
  key: string;
  value: string;
  displayValue: string;
  secret: boolean;
  isSet: boolean;
  source: "process" | "dotenv" | "map" | "unset";
}

export interface EnvironmentMicrofrontendData {
  source: "process" | "dotenv" | "map" | "composite";
  providerCount: number;
  configuredCount: number;
  variables: EnvironmentVariableDto[];
  update?: (updates: Record<string, string | null>) => Promise<EnvironmentVariableDto[]>;
}

// Any variable can back a manifest's secret field, regardless of its name.
function variableStatus(
  key: string,
  value: string | undefined,
  source: EnvironmentVariableDto["source"],
): EnvironmentVariableDto {
  const isSet = Boolean(value);

  return {
    key,
    value: "",
    displayValue: isSet ? "••••" : "Not set",
    secret: true,
    isSet,
    source,
  };
}

abstract class BaseEnvironment implements Environment {
  abstract get(key: string): string | undefined;
  abstract getAll(): Record<string, string>;

  getRequired(key: string): string {
    const value = this.get(key);

    if (value === undefined) throw new Error("Missing required environment variable: " + key);

    return value;
  }

  getOrDefault(key: string, fallback: string): string {
    return this.get(key) ?? fallback;
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }
}

export interface ProcessEnvironmentOptions {
  values?: NodeJS.ProcessEnv;
}

export class ProcessEnvironment extends BaseEnvironment implements Environment {
  private readonly values: NodeJS.ProcessEnv;

  constructor(options: ProcessEnvironmentOptions = {}) {
    super();
    this.values = options.values ?? process.env;
  }

  get(key: string): string | undefined {
    if (isReservedKey(key) || !Object.hasOwn(this.values, key)) return undefined;

    return normalizeValue(this.values[key]);
  }

  getAll(): Record<string, string> {
    return toEnvironmentRecord(Object.entries(this.values));
  }

  microfrontendData(): EnvironmentMicrofrontendData {
    return {
      source: "process",
      providerCount: 1,
      configuredCount: Object.keys(this.getAll()).length,
      variables: [],
    };
  }
}

export interface DotenvEnvironmentOptions {
  filePath?: string;
  exampleFilePath?: string;
  required?: boolean;
  cwd?: string;
}

export class DotenvEnvironment extends BaseEnvironment implements Environment {
  private readonly filePath: string;
  private readonly exampleFilePath: string;
  private values = new Map<string, string>();

  constructor(options: DotenvEnvironmentOptions = {}) {
    super();
    const cwd = options.cwd ?? process.cwd();
    this.filePath = resolve(cwd, options.filePath ?? ".env");
    this.exampleFilePath = resolve(cwd, options.exampleFilePath ?? ".env.example");

    if (!existsSync(this.filePath)) {
      if (options.required) throw new Error("Environment file not found: " + this.filePath);

      return;
    }

    this.values = parseDotenv(readFileSync(this.filePath, "utf8"));
  }

  get(key: string): string | undefined {
    return isReservedKey(key) ? undefined : normalizeValue(this.values.get(key));
  }

  getAll(): Record<string, string> {
    return toEnvironmentRecord(this.values);
  }

  microfrontendData(): EnvironmentMicrofrontendData {
    const variables = this.safeVariables();

    return {
      source: "dotenv",
      providerCount: 1,
      configuredCount: variables.filter(({ isSet }) => isSet).length,
      variables,
      update: async (updates) => {
        const changes = this.validateChanges(updates);

        if (changes.size) this.values = await updateDotenv(this.filePath, changes);

        return this.safeVariables();
      },
    };
  }

  private safeVariables(): EnvironmentVariableDto[] {
    const example = existsSync(this.exampleFilePath)
      ? parseDotenv(readFileSync(this.exampleFilePath, "utf8"))
      : new Map<string, string>();
    const keys = new Set([...example.keys(), ...this.values.keys()]);

    return [...keys].filter(isManagedKey).sort().map((key) => {
      if (Object.hasOwn(process.env, key)) return variableStatus(key, process.env[key], "process");

      const value = this.values.get(key);

      return variableStatus(key, value, value === undefined ? "unset" : "dotenv");
    });
  }

  private validateChanges(updates: Record<string, string | null>): Map<string, string | null> {
    if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
      throw new Error("Invalid environment updates");
    }

    const changes = new Map<string, string | null>();

    for (const [rawKey, value] of Object.entries(updates)) {
      const key = rawKey.trim();
      assertNotReserved(key);

      if (!isEnvironmentKey(key)) throw new Error("Invalid environment variable name");

      if (Object.hasOwn(process.env, key)) {
        throw new Error(key + " is supplied by the process environment and is read-only");
      }

      if (value !== null && typeof value !== "string") {
        throw new Error("Invalid value for environment variable: " + key);
      }

      if (value !== null && !value.trim()) continue;

      changes.set(key, value);
    }

    return changes;
  }
}

export class MapEnvironment extends BaseEnvironment implements Environment {
  private readonly values: Map<string, string>;

  constructor(options: Readonly<Record<string, string>> | { values?: Readonly<Record<string, string>> } = {}) {
    super();
    const values = "values" in options && typeof options.values === "object"
      ? options.values ?? {}
      : options as Readonly<Record<string, string>>;

    this.values = new Map(Object.entries(values).filter(([key]) => !isReservedKey(key)));
  }

  get(key: string): string | undefined {
    return normalizeValue(this.values.get(key));
  }

  getAll(): Record<string, string> {
    return toEnvironmentRecord(this.values);
  }

  set(key: string, value: string): void {
    assertNotReserved(key);
    this.values.set(key, value);
  }

  delete(key: string): void {
    assertNotReserved(key);
    this.values.delete(key);
  }

  microfrontendData(): EnvironmentMicrofrontendData {
    const variables = [...this.values]
      .filter(([key]) => isManagedKey(key))
      .map(([key, value]) => variableStatus(key, value, "map"));

    return {
      source: "map",
      providerCount: 1,
      configuredCount: variables.filter(({ isSet }) => isSet).length,
      variables,
    };
  }
}

export interface CompositeEnvironmentOptions extends DotenvEnvironmentOptions {
  providers?: readonly Environment[];
}

export class CompositeEnvironment extends BaseEnvironment implements Environment {
  private readonly providers: readonly Environment[];

  constructor(options: CompositeEnvironmentOptions = {}) {
    super();
    this.providers = options.providers ?? [new ProcessEnvironment(), new DotenvEnvironment(options)];

    if (this.providers.length === 0) throw new Error("CompositeEnvironment requires at least one provider");
  }

  get(key: string): string | undefined {
    if (isReservedKey(key)) return undefined;

    for (const provider of this.providers) {
      const value = provider.get(key);

      if (value !== undefined) return value;
    }

    return undefined;
  }

  getAll(): Record<string, string> {
    const entries = [...this.providers].reverse().flatMap((provider) => Object.entries(provider.getAll()));

    return toEnvironmentRecord(entries);
  }

  microfrontendData(): EnvironmentMicrofrontendData {
    const managed = this.providers.find((provider) => provider instanceof DotenvEnvironment);
    const data = managed?.microfrontendData();

    return {
      source: "composite",
      providerCount: this.providers.length,
      configuredCount: Object.keys(this.getAll()).length,
      variables: data?.variables ?? [],
      ...(data?.update ? { update: data.update } : {}),
    };
  }
}

function assertNotReserved(key: string): void {
  if (isReservedKey(key)) throw new Error("This environment key is reserved for the host");
}

function normalizeValue(value: string | undefined): string | undefined {
  return value === "" ? undefined : value;
}

function toEnvironmentRecord(entries: Iterable<readonly [string, string | undefined]>): Record<string, string> {
  const variables: [string, string][] = [];

  for (const [key, raw] of entries) {
    const value = normalizeValue(raw);

    if (value !== undefined && !isReservedKey(key)) variables.push([key, value]);
  }

  return Object.fromEntries(variables);
}
