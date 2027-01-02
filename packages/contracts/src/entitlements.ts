/**
 * What a plan can switch on. One entitlement per product module (PlatformModules.md). Keys are
 * stable: they are stored with plans and overrides. Control-plane and security features (sign-in,
 * audit log, members, billing) are never entitlements; every organisation always has them.
 */
export const MODULE_ENTITLEMENTS = {
  'module.people': 'People & Core HR',
  'module.organization': 'Organization Management',
  'module.attendance': 'Time & Attendance',
  'module.leave': 'Leave & Absence',
  'module.roster': 'Shift & Roster',
  'module.payroll': 'Payroll & Compensation',
  'module.benefits': 'Employee Benefits',
  'module.expenses': 'Expenses & Reimbursements',
  'module.recruitment': 'Recruitment & ATS',
  'module.onboarding': 'Onboarding & Offboarding',
  'module.performance': 'Performance Management',
  'module.learning': 'Learning & Development',
  'module.succession': 'Career & Succession',
  'module.engagement': 'Employee Engagement',
  'module.recognition': 'Rewards & Recognition',
  'module.employee_self_service': 'Employee Self-Service',
  'module.manager_self_service': 'Manager Self-Service',
  'module.helpdesk': 'HR Helpdesk',
  'module.communication': 'Workplace Communication',
  'module.assets': 'Asset Management',
  'module.timesheets': 'Timesheets & Projects',
  'module.employee_relations': 'Employee Relations',
  'module.documents': 'Documents & Policies',
  'module.workplace': 'Workplace Management',
  'module.wellbeing': 'Employee Wellbeing',
  'module.compliance': 'Compliance Management',
  'module.analytics': 'People Analytics',
  'module.workforce_planning': 'Workforce Planning',
  'module.automation': 'Workflow Automation',
  'module.custom_objects': 'Forms & Custom Objects',
  'module.contractors': 'Contractor Management',
  'module.global_workforce': 'Global Workforce',
  'module.reporting': 'Reporting Studio',
  'module.marketplace': 'Integration Marketplace',
} as const;

export type EntitlementKey = keyof typeof MODULE_ENTITLEMENTS;

export const ENTITLEMENT_KEYS = Object.keys(MODULE_ENTITLEMENTS) as EntitlementKey[];

export function isEntitlementKey(value: string): value is EntitlementKey {
  return Object.hasOwn(MODULE_ENTITLEMENTS, value);
}

/**
 * Currencies Bloomonn bills in, one per planned regional pack (India, US, EU, UK, UAE, Singapore).
 * All use two minor-unit digits.
 */
export const BILLING_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'] as const;

export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

export function isBillingCurrency(value: string): value is BillingCurrency {
  return (BILLING_CURRENCIES as readonly string[]).includes(value);
}
