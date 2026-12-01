const registeredSecrets = new Set<string>();

/**
 * Register a secret so it is redacted from commands, errors, logs, and issues.
 * Short values are ignored to avoid corrupting ordinary output.
 */
export function registerSecret(value: string | undefined): void {
  const trimmed = (value || '').trim();
  if (trimmed.length >= 4) {
    registeredSecrets.add(trimmed);
  }
}

export function clearRegisteredSecrets(): void {
  registeredSecrets.clear();
}

/** Redact known token shapes and explicitly registered secret values. */
export function redactSecrets(value: string): string {
  if (!value) return value;

  let out = value;
  for (const secret of registeredSecrets) {
    out = out.split(secret).join('[REDACTED]');
  }

  out = out.replace(/x-access-token:[^@\s]+@/g, 'x-access-token:[REDACTED]@');
  out = out.replace(/(gh[pso]_|github_pat_)[A-Za-z0-9_-]{12,}/g, 'gh*_REDACTED');
  out = out.replace(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, 'jwt_REDACTED');
  out = out.replace(/(Authorization:\s*(?:Bearer|Token)\s+)\S+/gi, '$1[REDACTED]');
  return out;
}
