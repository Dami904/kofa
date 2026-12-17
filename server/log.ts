// One JSON line per event. Never pass ticket secrets, gate codes or keys in here.
type Fields = Record<string, unknown>;
const write = (level: string, what: string, f: Fields) => {
  if (process.env.LOG === "off") return;
  (level === "error" ? console.error : console.log)(JSON.stringify({ at: new Date().toISOString(), level, what, ...f }));
};
export const log = {
  info: (what: string, f: Fields = {}) => write("info", what, f),
  warn: (what: string, f: Fields = {}) => write("warn", what, f),
  error: (what: string, err: unknown, f: Fields = {}) => write("error", what, { ...f, kind: err instanceof Error ? err.constructor.name : typeof err, error: err instanceof Error ? err.message : String(err) }),
};
