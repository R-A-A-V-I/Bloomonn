import {
  Bot,
  Briefcase,
  CalendarClock,
  ChartColumn,
  GraduationCap,
  HeartHandshake,
  House,
  Network,
  Plug,
  Settings,
  Target,
  Users,
  Wallet,
  Workflow,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { Me } from './api';

export interface NavLink {
  href: string;
  label: string;
  /** Shown only with this permission. The API checks it again; hiding a link is not security. */
  permission?: string;
}

export interface NavSection {
  key: string;
  label: string;
  icon: LucideIcon;
  /** Pages that exist today. A section with none is not shown, so nobody lands on a dead end. */
  links: NavLink[];
}

/**
 * The navigation from DesignSystem.md, in its order. Modules arrive phase by phase (Plan-Phases.md)
 * and add their links here; until then their sections stay hidden.
 */
export const NAVIGATION: readonly NavSection[] = [
  { key: 'home', label: 'Home', icon: House, links: [{ href: '/', label: 'Home' }] },
  { key: 'people', label: 'People', icon: Users, links: [] },
  { key: 'organization', label: 'Organization', icon: Network, links: [] },
  { key: 'time', label: 'Time & Leave', icon: CalendarClock, links: [] },
  { key: 'payroll', label: 'Payroll', icon: Wallet, links: [] },
  { key: 'recruitment', label: 'Recruitment', icon: Briefcase, links: [] },
  { key: 'performance', label: 'Performance', icon: Target, links: [] },
  { key: 'learning', label: 'Learning', icon: GraduationCap, links: [] },
  { key: 'engagement', label: 'Engagement', icon: HeartHandshake, links: [] },
  { key: 'operations', label: 'Operations', icon: Wrench, links: [] },
  { key: 'analytics', label: 'Analytics', icon: ChartColumn, links: [] },
  { key: 'ai', label: 'AI', icon: Bot, links: [] },
  { key: 'automations', label: 'Automations', icon: Workflow, links: [] },
  { key: 'integrations', label: 'Integrations', icon: Plug, links: [] },
  {
    key: 'settings',
    label: 'Settings',
    icon: Settings,
    links: [
      { href: '/settings/invitations', label: 'Invite people', permission: 'member:invite' },
      { href: '/settings/billing', label: 'Plan and billing', permission: 'billing:read' },
      { href: '/settings/audit', label: 'Audit log', permission: 'audit:read' },
    ],
  },
];

/** The sections and links this person may see. */
export function navigationFor(me: Me): NavSection[] {
  const permissions = new Set(me.grants.map((grant) => grant.permission));
  return NAVIGATION.map((section) => ({
    ...section,
    links: section.links.filter((link) => !link.permission || permissions.has(link.permission)),
  })).filter((section) => section.links.length > 0);
}
