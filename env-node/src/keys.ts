export function isEnvironmentKey(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
}

export function isReservedKey(key: string): boolean {
  return /^PLAIOS_ADMIN_/i.test(key.trim());
}

export function isManagedKey(key: string): boolean {
  return isEnvironmentKey(key) && !isReservedKey(key);
}
