export const SUPPORT_EMAIL = "support@interacti.xyz";

export function supportMailto(subject?: string): string {
  const address = `mailto:${SUPPORT_EMAIL}`;
  return subject === undefined
    ? address
    : `${address}?subject=${encodeURIComponent(subject)}`;
}
