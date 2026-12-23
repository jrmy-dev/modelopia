// With site data blocked, localStorage access throws a SecurityError: preferences then simply
// last as long as the page instead of blanking it or swallowing the change being made.

export function readStore(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStore(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Nothing to do: the change still applies to this page.
  }
}
