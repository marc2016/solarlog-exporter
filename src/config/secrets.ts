import type { InfluxConfig, Installation } from "./schema.ts";

/** Installation as returned by the API: no password, only whether one is set. */
export type PublicInstallation = Omit<Installation, "source"> & {
  source:
    | { type: "ftp"; host: string; port: number; username: string; directory: string; passwordSet: boolean }
    | { type: "local"; directory: string };
};

export type PublicInflux = Omit<InfluxConfig, "token"> & { tokenSet: boolean };

export function publicInstallation(i: Installation): PublicInstallation {
  if (i.source.type === "ftp") {
    const { password, ...rest } = i.source;
    return { ...i, source: { ...rest, passwordSet: password !== "" } };
  }
  return { ...i, source: { ...i.source } };
}

export function publicInflux(c: InfluxConfig): PublicInflux {
  const { token, ...rest } = c;
  return { ...rest, tokenSet: token !== "" };
}

/** undefined keeps the stored secret, "" clears it, anything else replaces it. */
export function mergeSecret(stored: string, input: string | undefined): string {
  return input === undefined ? stored : input;
}
