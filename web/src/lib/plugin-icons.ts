import {
  Activity,
  Bell,
  Cloud,
  Database,
  Globe,
  Link2,
  Plug,
  Puzzle,
  Server,
  Settings2,
  Shield,
  Terminal,
  type LucideIcon,
} from 'lucide-react';

/** 内置菜单图标集（固定 12 个名称；大小写敏感；未知/缺失回退 puzzle）。 */
export const PLUGIN_ICON_MAP: Readonly<Record<string, LucideIcon>> = Object.freeze({
  puzzle: Puzzle,
  server: Server,
  terminal: Terminal,
  database: Database,
  cloud: Cloud,
  shield: Shield,
  link: Link2,
  bell: Bell,
  globe: Globe,
  activity: Activity,
  plug: Plug,
  settings: Settings2,
});

export function pluginIcon(name?: string | null): LucideIcon {
  if (!name || !Object.hasOwn(PLUGIN_ICON_MAP, name)) return Puzzle;
  return PLUGIN_ICON_MAP[name];
}

export const PLUGIN_ICON_NAMES = Object.freeze(Object.keys(PLUGIN_ICON_MAP));
