// `ah config`: shows every setting and the file that set it, and changes the user's own settings.
import { existsSync } from "node:fs";
import { loadSettings, saveUserSetting, SETTING_KEYS, type SettingKey } from "../config/settings.ts";
import { UsageError } from "../usage.ts";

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
    for (const warning of settings.warnings) process.stderr.write(`ah: ${warning}\n`);
    return 0;
  }
  if (action !== "set" && action !== "unset") throw new UsageError("Use: ah config, ah config set <setting> <value>, or ah config unset <setting>.");
  if (!isKey(key)) throw new UsageError(`Name a setting: ${SETTING_KEYS.join(", ")}.`);
  if (action === "set" && !value) throw new UsageError(`Give a value: ah config set ${key} <value>.`);
  const path = saveUserSetting(key, action === "set" ? value : undefined);
  process.stderr.write(action === "set" ? `Set ${key} to ${value} in ${path}.\n` : `Removed ${key} from ${path}.\n`);
  return 0;
}
