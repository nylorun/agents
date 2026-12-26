import { CliError, HelpRequest, isHelp } from "./errors.js";

/** What a command writes to, and where it works. */
export interface Terminal {
  out(line: string): void;
  err(line: string): void;
  cwd: string;
}

export const usageError = (message: string) => new CliError(message, 2);

/**
 * `args` as the options `allowed` names, and the rest. `--help` or `-h` anywhere is a
 * `HelpRequest` for `usage`; an option `allowed` does not name is a usage error.
 */
export function parseFlags(
  args: readonly string[],
  allowed: { booleans?: readonly string[]; values?: readonly string[] },
  usage: string,
): { rest: string[]; booleans: Set<string>; values: Map<string, string> } {
  const booleans = new Set<string>();
  const values = new Map<string, string>();
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (isHelp(arg)) throw new HelpRequest(usage);
    if (!arg.startsWith("-")) rest.push(arg);
    else if (allowed.booleans?.includes(arg)) booleans.add(arg);
    else if (allowed.values?.includes(arg)) {
      const value = args[++index];
      if (value === undefined || value.startsWith("-")) throw usageError(`${arg} requires a value.`);
      values.set(arg, value);
    } else throw usageError(`Unknown option ${arg}.\n\n${usage}`);
  }
  return { rest, booleans, values };
}
