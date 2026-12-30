// `keyser config`: shows every setting and the file that set it, and changes the user's own settings.
import { existsSync } from "node:fs";
import { loadSettings, saveUserSetting, SETTING_KEYS, type SettingKey } from "../config/settings.ts";
import { checkModelName } from "../providers/models.ts";
import { UsageError } from "../io/usage.ts";

const isKey = (key: string | undefined): key is SettingKey => SETTING_KEYS.includes(key as SettingKey);

export function config(args: string[]): number {
  const [action, key, value] = args;
  if (!action) {
    const settings = loadSettings(process.cwd());
    for (const k of SETTING_KEYS) {
      const v = settings.values[k];
      process.stdout.write(`${k.padEnd(10)} ${v === undefined ? "(not set)" : `${v}  (from ${settings.sources[k]})`}\n`);
    }
    process.stdout.write("\nFiles, later ones win:\n");
    for (const file of settings.files) process.stdout.write(`  ${file}${existsSync(file) ? "" : "  (not there)"}\n`);
    for (const warning of settings.warnings) process.stderr.write(`keyser: ${warning}\n`);
    return 0;
  }
  if (action !== "set" && action !== "unset" && action !== "get") throw new UsageError("Use: keyser config, keyser config get <setting>, keyser config set <setting> <value>, or keyser config unset <setting>.");
  if (!isKey(key)) throw new UsageError(`Name a setting: ${SETTING_KEYS.join(", ")}.`);
  if (action === "get") {
    // The value alone, for scripts. Nothing is printed, and the exit code is 1, when the setting is not set.
    const v = loadSettings(process.cwd()).values[key];
    if (v !== undefined) process.stdout.write(`${v}\n`);
    return v === undefined ? 1 : 0;
  }
  if (action === "set" && !value) throw new UsageError(`Give a value: keyser config set ${key} <value>.`);
  if (args.length > 3) throw new UsageError(`Put a value with spaces in quotes: keyser config set ${key} "${args.slice(2).join(" ")}"`);
  if (action === "set" && key === "model") checkModelName(value!);
  const path = saveUserSetting(key, action === "set" ? value : undefined);
  process.stderr.write(action === "set" ? `Set ${key} to ${value} in ${path}.\n` : `Removed ${key} from ${path}.\n`);
  return 0;
}
